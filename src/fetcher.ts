import zlib from "node:zlib";
import type { Readable } from "node:stream";
import { Agent, ProxyAgent, request, type Dispatcher } from "undici";
import { assertHostAllowed, assertResolvesPublic, BlockedAddressError, createGuardedLookup } from "./guard.js";
import { normalizeUrl } from "./url.js";

export type FetchErrorCode =
  | "BLOCKED_ADDRESS"
  | "REDIRECT_BLOCKED"
  | "TOO_MANY_REDIRECTS"
  | "TOO_LARGE"
  | "TIMEOUT"
  | "HTTP_STATUS"
  | "RATE_LIMITED"
  | "UNSUPPORTED_TYPE"
  | "NETWORK";

export class FetchError extends Error {
  constructor(
    readonly code: FetchErrorCode,
    message: string,
    readonly details: { status?: number; url?: string; proxyFailed?: boolean } = {},
  ) {
    super(message);
    this.name = "FetchError";
  }
}

export interface FetcherOptions {
  userAgent: string;
  /** Whole request limit, headers and body, in milliseconds */
  timeoutMs?: number;
  /** Largest body accepted after decompression, in bytes */
  maxBytes?: number;
  maxRedirects?: number;
  /** Extra attempts after the first one, for timeouts, network errors, 429 and 5xx */
  retries?: number;
  /** First backoff delay, doubled on each retry */
  retryBaseMs?: number;
  /** Longest Retry-After we are willing to wait; longer asks fail as RATE_LIMITED */
  maxRetryAfterMs?: number;
  /** Lets the crawler reach localhost and private networks. Off by default. */
  allowPrivateNetwork?: boolean;
  /** Extra request headers. User-Agent from userAgent always wins. */
  headers?: Record<string, string>;
  /** Test hooks */
  sleep?: (ms: number) => Promise<void>;
  resolver?: Parameters<typeof createGuardedLookup>[1];
}

export interface FetchCallOptions {
  // Content types to accept, exact match on the type. Include the wildcard type (star slash star) to accept anything.
  accept?: string[];
  maxBytes?: number;
  proxyUrl?: string;
  /** Called for every redirect target; return false to stop there */
  allowRedirect?: (url: string) => boolean | Promise<boolean>;
  /** Do not retry; used for cheap checks like robots.txt and proxy health */
  noRetry?: boolean;
}

export interface FetchResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
  /** The decompressed body bytes, for callers that need binary data */
  bytes: Buffer;
  /** Response headers, lowercased, without transport headers that no longer apply after decompression */
  headers: Record<string, string>;
  redirects: string[];
}

// Headers that describe the wire format, which is gone once we decompress
const TRANSPORT_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"]);

const plainHeaders = (headers: Dispatcher.ResponseData["headers"]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || TRANSPORT_HEADERS.has(name.toLowerCase())) continue;
    out[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  return out;
};

export const HTML_TYPES = ["text/html", "application/xhtml+xml"];
const DEFAULTS = {
  timeoutMs: 15_000,
  maxBytes: 5 * 1024 * 1024,
  maxRedirects: 5,
  retries: 2,
  retryBaseMs: 500,
  maxRetryAfterMs: 30_000,
};
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Hides the password in a proxy URL so it never reaches logs or output */
export const redactProxy = (proxyUrl: string): string => {
  try {
    const url = new URL(proxyUrl);
    if (url.password) url.password = "****";
    if (url.username) url.username = "****";
    return url.toString().replace(/\/$/, "");
  } catch {
    return "[invalid proxy]";
  }
};

/** Reads Retry-After as seconds or an HTTP date */
export const parseRetryAfter = (value: string | undefined, now = Date.now()): number | null => {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
};

const headerValue = (headers: Dispatcher.ResponseData["headers"], name: string): string | undefined => {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
};

const charsetOf = (contentType: string): string => {
  const match = /charset\s*=\s*"?([\w.:-]+)"?/i.exec(contentType);
  return match?.[1]?.toLowerCase() ?? "utf-8";
};

const decode = (bytes: Buffer, contentType: string): string => {
  try {
    return new TextDecoder(charsetOf(contentType)).decode(bytes);
  } catch {
    // Unknown charset label, fall back to UTF-8
    return new TextDecoder("utf-8").decode(bytes);
  }
};

const decompressor = (encoding: string | undefined): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null => {
  switch ((encoding ?? "").trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return zlib.createGunzip();
    case "deflate":
      return zlib.createInflate();
    case "br":
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
};

/**
 * Reads a body while counting bytes after decompression, so a small
 * compressed response cannot expand into gigabytes (a zip bomb).
 */
const readLimited = async (body: Readable, encoding: string | undefined, maxBytes: number, url: string): Promise<Buffer> => {
  const unzip = decompressor(encoding);
  // pipe() does not forward errors, so a failed or aborted body must stop the decompressor too
  if (unzip) body.on("error", (err) => unzip.destroy(err));
  const source: AsyncIterable<Buffer> = unzip ? body.pipe(unzip) : body;
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of source) {
      total += chunk.length;
      if (total > maxBytes) {
        throw new FetchError("TOO_LARGE", `Response from ${url} is larger than ${maxBytes} bytes`, { url });
      }
      chunks.push(chunk);
    }
  } catch (err) {
    body.destroy();
    unzip?.destroy();
    throw err;
  }
  return Buffer.concat(chunks);
};

const isTimeout = (err: unknown): boolean => {
  const e = err as { name?: string; code?: string };
  return e?.name === "TimeoutError" || e?.name === "AbortError" || /TIMEOUT/i.test(e?.code ?? "");
};

const isRetryable = (err: unknown): boolean =>
  err instanceof FetchError
    ? err.code === "TIMEOUT" || err.code === "NETWORK" || (err.code === "HTTP_STATUS" && RETRY_STATUSES.has(err.details.status ?? 0))
    : false;

export interface Fetcher {
  fetch: (url: string, call?: FetchCallOptions) => Promise<FetchResult>;
  close: () => Promise<void>;
}

export const createFetcher = (options: FetcherOptions): Fetcher => {
  // Undefined values must not overwrite defaults, so drop them before merging
  const defined = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) as FetcherOptions;
  const cfg = { ...DEFAULTS, ...defined };
  const allowPrivate = cfg.allowPrivateNetwork ?? false;
  const sleep = cfg.sleep ?? defaultSleep;

  const lookup = createGuardedLookup(allowPrivate, cfg.resolver);
  const direct = new Agent({
    connect: { lookup: lookup as never, timeout: cfg.timeoutMs },
    headersTimeout: cfg.timeoutMs,
    bodyTimeout: cfg.timeoutMs,
  });
  const proxies = new Map<string, ProxyAgent>();

  const dispatcherFor = (proxyUrl?: string): Dispatcher => {
    if (!proxyUrl) return direct;
    let agent = proxies.get(proxyUrl);
    if (!agent) {
      agent = new ProxyAgent({ uri: proxyUrl, headersTimeout: cfg.timeoutMs, bodyTimeout: cfg.timeoutMs });
      proxies.set(proxyUrl, agent);
    }
    return agent;
  };

  // One request with no retries. Follows redirects by hand so every hop is checked.
  const fetchOnce = async (startUrl: string, call: FetchCallOptions): Promise<FetchResult> => {
    const accept = call.accept ?? HTML_TYPES;
    const maxBytes = call.maxBytes ?? cfg.maxBytes;
    const signal = AbortSignal.timeout(cfg.timeoutMs);
    const redirects: string[] = [];
    let current = startUrl;

    for (;;) {
      const target = new URL(current);
      try {
        if (call.proxyUrl) await assertResolvesPublic(target.hostname, allowPrivate, cfg.resolver);
        else assertHostAllowed(target.hostname, allowPrivate);
      } catch (err) {
        if (err instanceof BlockedAddressError) throw new FetchError("BLOCKED_ADDRESS", err.message, { url: current });
        throw new FetchError("NETWORK", `Could not resolve ${target.hostname}`, { url: current });
      }

      let res: Dispatcher.ResponseData;
      try {
        res = await request(current, {
          method: "GET",
          dispatcher: dispatcherFor(call.proxyUrl),
          signal,
          headers: {
            accept: `${accept.join(", ")};q=0.9, */*;q=0.1`,
            "accept-encoding": "gzip, deflate, br",
            ...cfg.headers,
            "user-agent": cfg.userAgent,
          },
        });
      } catch (err) {
        if (err instanceof BlockedAddressError || (err as { cause?: unknown })?.cause instanceof BlockedAddressError) {
          const blocked = err instanceof BlockedAddressError ? err : ((err as { cause: Error }).cause);
          throw new FetchError("BLOCKED_ADDRESS", blocked.message, { url: current });
        }
        if (isTimeout(err)) throw new FetchError("TIMEOUT", `Timed out fetching ${current}`, { url: current });
        throw new FetchError("NETWORK", `Network error fetching ${current}: ${(err as Error).message}`, {
          url: current,
          proxyFailed: Boolean(call.proxyUrl),
        });
      }

      const status = res.statusCode;
      if (REDIRECT_STATUSES.has(status)) {
        res.body.destroy();
        const location = headerValue(res.headers, "location");
        const next = location ? normalizeUrl(location, current) : null;
        if (!next) throw new FetchError("REDIRECT_BLOCKED", `Redirect from ${current} has no usable location`, { url: current });
        if (redirects.length >= cfg.maxRedirects) {
          throw new FetchError("TOO_MANY_REDIRECTS", `More than ${cfg.maxRedirects} redirects from ${startUrl}`, { url: current });
        }
        if (call.allowRedirect && !(await call.allowRedirect(next))) {
          throw new FetchError("REDIRECT_BLOCKED", `Redirect to ${next} is outside the crawl`, { url: next });
        }
        redirects.push(next);
        current = next;
        continue;
      }

      if (status === 407) {
        res.body.destroy();
        throw new FetchError("NETWORK", "Proxy authentication failed", { status, url: current, proxyFailed: true });
      }

      if (status < 200 || status >= 300) {
        res.body.destroy();
        const err = new FetchError("HTTP_STATUS", `HTTP ${status} from ${current}`, { status, url: current });
        (err as FetchError & { retryAfter?: string }).retryAfter = headerValue(res.headers, "retry-after");
        throw err;
      }

      const contentType = headerValue(res.headers, "content-type") ?? "";
      const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!accept.includes("*/*") && !accept.some((a) => type === a)) {
        res.body.destroy();
        throw new FetchError("UNSUPPORTED_TYPE", `Skipped ${current}: content type "${type || "none"}"`, { url: current });
      }

      const declared = Number(headerValue(res.headers, "content-length") ?? NaN);
      if (Number.isFinite(declared) && declared > maxBytes) {
        res.body.destroy();
        throw new FetchError("TOO_LARGE", `Response from ${current} is larger than ${maxBytes} bytes`, { url: current });
      }

      let bytes: Buffer;
      try {
        bytes = await readLimited(res.body as unknown as Readable, headerValue(res.headers, "content-encoding"), maxBytes, current);
      } catch (err) {
        if (err instanceof FetchError) throw err;
        if (isTimeout(err)) throw new FetchError("TIMEOUT", `Timed out reading ${current}`, { url: current });
        throw new FetchError("NETWORK", `Could not read ${current}: ${(err as Error).message}`, { url: current });
      }

      return {
        url: startUrl,
        finalUrl: current,
        status,
        contentType,
        body: decode(bytes, contentType),
        bytes,
        headers: plainHeaders(res.headers),
        redirects,
      };
    }
  };

  const fetchWithRetry = async (url: string, call: FetchCallOptions = {}): Promise<FetchResult> => {
    const attempts = call.noRetry ? 1 : cfg.retries + 1;
    let lastError: unknown;

    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await fetchOnce(url, call);
      } catch (err) {
        lastError = err;
        if (!isRetryable(err) || attempt === attempts - 1) break;

        let wait = cfg.retryBaseMs * 2 ** attempt + Math.floor(Math.random() * cfg.retryBaseMs);
        const retryAfter = parseRetryAfter((err as { retryAfter?: string }).retryAfter);
        if (retryAfter !== null) {
          if (retryAfter > cfg.maxRetryAfterMs) {
            throw new FetchError("RATE_LIMITED", `${url} asked us to wait ${Math.ceil(retryAfter / 1000)}s, giving up`, {
              status: (err as FetchError).details.status,
              url,
            });
          }
          wait = Math.max(wait, retryAfter);
        }
        await sleep(wait);
      }
    }
    throw lastError;
  };

  return {
    fetch: fetchWithRetry,
    close: async () => {
      await Promise.all([direct.close(), ...[...proxies.values()].map((p) => p.close())]);
    },
  };
};
