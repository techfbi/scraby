import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { AiError, createAiClient, keyFor, PROVIDERS, type AiClient, type AiProvider } from "../ai.js";
import { crawl, CrawlConfigError, type CrawledPage, type CrawlIssue, type CrawlOptions, type RenderMode } from "../crawler.js";
import {
  createFieldExtractor,
  dateFilterReason,
  freeValues,
  hasDateFilters,
  localToday,
  parseFieldSpecs,
  type DateFilters,
  type FieldExtractor,
  type FieldSpec,
} from "../fields.js";
import { RenderUnavailableError } from "../render.js";
import { VERSION } from "../version.js";
import { renderMarkdown } from "./markdown.js";
import { uiPage } from "./page.js";

/**
 * Local web interface. Serves one page and one streaming endpoint that runs
 * a crawl and sends each saved page as a line of JSON.
 *
 * It listens on 127.0.0.1 only. Because any website the user visits could
 * try to call it, every API call must carry a random token that only the
 * served page knows, sent in a custom header (which other origins cannot
 * send without a CORS preflight this server never approves). The Host header
 * is checked too, which stops DNS rebinding.
 */

export interface UiServerOptions {
  /** Port to listen on. 0 picks a free port. */
  port?: number;
  allowPrivateNetwork?: boolean;
  userAgent?: string;
  browserChannel?: string;
  proxies?: string[];
  /** Crawls that may run at the same time. Default 2. */
  maxConcurrentCrawls?: number;
  /** Where AI keys are read from (only SCRABY_ names). Default process.env. */
  env?: NodeJS.ProcessEnv;
  /** Test hook, merged into every crawl */
  crawlOverrides?: Partial<CrawlOptions>;
  /** Test hook: other base URLs for AI providers, by provider id */
  aiBaseUrls?: Record<string, string>;
  /** Test hook for the AI clients */
  aiClientOverrides?: { sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; rpm?: number };
}

export interface UiServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

export const UI_LIMITS = { maxDepth: 5, maxPages: 500, maxBodyBytes: 16 * 1024, maxFieldsText: 4000, maxInstructions: 1000 } as const;

export interface ExtractRequest {
  fields: FieldSpec[];
  instructions: string;
  /** null means no AI: only the page address and embedded data are used */
  provider: string | null;
  model: string | null;
  onlyListings: boolean;
  dates: DateFilters;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const parseDates = (value: unknown): DateFilters => {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object") throw new BadRequest(400, "dates must be an object");
  const d = value as Record<string, unknown>;
  const out: DateFilters = { openOnly: d.openOnly === true };
  for (const key of ["postedFrom", "postedTo", "closingFrom", "closingTo"] as const) {
    const v = d[key];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string" || !ISO_DAY.test(v) || Number.isNaN(Date.parse(v))) throw new BadRequest(400, `${key} must be a date like 2027-01-31`);
    out[key] = v;
  }
  if (out.postedFrom && out.postedTo && out.postedFrom > out.postedTo) throw new BadRequest(400, "The posted date range ends before it starts");
  if (out.closingFrom && out.closingTo && out.closingFrom > out.closingTo) throw new BadRequest(400, "The closing date range ends before it starts");
  return out;
};

/** A date filter needs its date as a field; add it when the list lacks one */
const withFilterFields = (fields: FieldSpec[], dates: DateFilters): FieldSpec[] => {
  const out = [...fields];
  const add = (label: string): void => {
    const [spec] = parseFieldSpecs(label);
    if (!spec) return;
    let key = spec.key;
    for (let n = 2; out.some((f) => f.key === key); n++) key = `${spec.key}_${n}`;
    out.push({ ...spec, key });
  };
  if ((dates.openOnly || dates.closingFrom || dates.closingTo) && !out.some((f) => f.kind === "closing")) add("Closing date");
  if ((dates.postedFrom || dates.postedTo) && !out.some((f) => f.kind === "posted")) add("Date posted");
  return out;
}

interface CrawlRequest {
  url: string;
  depth: number;
  maxPages: number;
  subdomains: boolean;
  render: RenderMode;
  extract: ExtractRequest | null;
}

class BadRequest extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const readBody = (req: http.IncomingMessage, limit: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new BadRequest(413, "Request is too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

const intField = (value: unknown, name: string, fallback: number, min: number, max: number): number => {
  if (value === undefined || value === null || value === "") return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new BadRequest(400, `${name} must be a whole number from ${min} to ${max}`);
  return n;
};

/** Validates the JSON body of a crawl request */
export const parseCrawlRequest = (body: string): CrawlRequest => {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw new BadRequest(400, "Request body must be JSON");
  }
  if (!data || typeof data !== "object") throw new BadRequest(400, "Request body must be a JSON object");

  let url = typeof data.url === "string" ? data.url.trim() : "";
  if (!url) throw new BadRequest(400, "Paste a link to crawl");
  if (url.length > 2048) throw new BadRequest(400, "That link is too long");
  // People often paste "example.com" without a scheme
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `https://${url}`;

  const render = (data.render ?? "never") as RenderMode;
  if (!["never", "auto", "always"].includes(render)) throw new BadRequest(400, "render must be never, auto or always");

  return {
    url,
    depth: intField(data.depth, "depth", 2, 0, UI_LIMITS.maxDepth),
    maxPages: intField(data.maxPages, "maxPages", 50, 1, UI_LIMITS.maxPages),
    subdomains: data.subdomains === true,
    render,
    extract: parseExtract(data.extract),
  };
};

const parseExtract = (value: unknown): ExtractRequest | null => {
  if (value === undefined || value === null || value === false) return null;
  if (typeof value !== "object") throw new BadRequest(400, "extract must be an object");
  const e = value as Record<string, unknown>;
  const fieldsText = typeof e.fields === "string" ? e.fields : "";
  if (fieldsText.length > UI_LIMITS.maxFieldsText) throw new BadRequest(400, "The field list is too long");
  const fields = parseFieldSpecs(fieldsText);
  if (fields.length === 0) throw new BadRequest(400, "List at least one field to extract, for example: Title, Closing date, Link");
  const instructions = typeof e.instructions === "string" ? e.instructions.trim() : "";
  if (instructions.length > UI_LIMITS.maxInstructions) throw new BadRequest(400, "The extra instructions are too long");
  const provider = typeof e.provider === "string" && e.provider ? e.provider : null;
  if (provider !== null && !PROVIDERS[provider]) throw new BadRequest(400, `Unknown AI provider "${provider}"`);
  const model = typeof e.model === "string" && e.model.trim() ? e.model.trim().slice(0, 200) : null;
  const dates = parseDates(e.dates);
  return { fields: withFilterFields(fields, dates), instructions, provider, model, onlyListings: e.onlyListings !== false, dates };
};

const sameToken = (given: string | string[] | undefined, expected: Buffer): boolean => {
  if (typeof given !== "string") return false;
  const buf = Buffer.from(given);
  return buf.length === expected.length && timingSafeEqual(buf, expected);
};

const sendJson = (res: http.ServerResponse, status: number, value: unknown): void => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
};

/** What the page receives for each saved page */
const toUiPage = (page: CrawledPage) => ({
  url: page.url,
  finalUrl: page.finalUrl,
  depth: page.depth,
  status: page.status,
  title: page.title,
  description: page.description,
  lang: page.lang,
  canonical: page.canonical,
  wordCount: page.wordCount,
  rendered: page.rendered,
  fetchedAt: page.fetchedAt,
  markdown: page.markdown,
  html: renderMarkdown(page.markdown),
  chunks: page.chunks,
});

export const startUiServer = async (options: UiServerOptions = {}): Promise<UiServer> => {
  const token = randomBytes(24).toString("base64url");
  const tokenBytes = Buffer.from(token);
  const maxCrawls = options.maxConcurrentCrawls ?? 2;
  const running = new Set<AbortController>();
  let port = 0;

  const env = options.env ?? process.env;

  /** One client per provider, so pacing is shared across crawls */
  const aiClients = new Map<string, AiClient>();
  const aiClientFor = (provider: AiProvider): AiClient => {
    let client = aiClients.get(provider.id);
    if (!client) {
      client = createAiClient({
        provider,
        apiKey: keyFor(provider, env),
        baseUrl: options.aiBaseUrls?.[provider.id],
        ...options.aiClientOverrides,
      });
      aiClients.set(provider.id, client);
    }
    return client;
  };

  const authorized = (req: http.IncomingMessage, res: http.ServerResponse): boolean => {
    if (!sameToken(req.headers["x-scraby-token"], tokenBytes)) {
      sendJson(res, 403, { error: "Missing or wrong token. Reload the page." });
      return false;
    }
    const site = req.headers["sec-fetch-site"];
    if (site && site !== "same-origin") {
      sendJson(res, 403, { error: "Cross-site requests are not allowed" });
      return false;
    }
    return true;
  };

  /** Which AI providers can be used. Never includes the keys themselves. */
  const aiStatus = (res: http.ServerResponse): void =>
    sendJson(res, 200, {
      providers: Object.values(PROVIDERS).map((p) => ({
        id: p.id,
        label: p.label,
        keyEnv: p.keyEnv,
        keyUrl: p.keyUrl,
        configured: p.keyEnv ? keyFor(p, env) !== null : true,
      })),
    });

  const aiModels = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const id = new URL(req.url ?? "/", "http://local").searchParams.get("provider") ?? "";
    const provider = PROVIDERS[id];
    if (!provider) return sendJson(res, 400, { error: "Unknown AI provider" });
    try {
      const models = await aiClientFor(provider).listModels();
      sendJson(res, 200, { models, preferred: provider.preferModel(models) ?? null });
    } catch (err) {
      sendJson(res, err instanceof AiError && err.code === "NO_KEY" ? 400 : 502, { error: (err as Error).message });
    }
  };

  const allowedHost = (host: string | undefined): boolean => {
    const h = (host ?? "").toLowerCase();
    return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
  };

  const servePage = (res: http.ServerResponse): void => {
    const nonce = randomBytes(16).toString("base64");
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        // Crawled pages show their own images
        "img-src http: https: data: blob:",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
    });
    res.end(uiPage({ nonce, token, version: VERSION }));
  };

  /** Sets up field extraction for one crawl; the model is picked automatically when none is given */
  const prepareExtractor = async (
    spec: ExtractRequest,
  ): Promise<{ extractor: FieldExtractor; provider: string | null; model: string | null }> => {
    if (!spec.provider) {
      return {
        extractor: createFieldExtractor({ fields: spec.fields, onlyListings: spec.onlyListings, dates: spec.dates }),
        provider: null,
        model: null,
      };
    }
    const provider = PROVIDERS[spec.provider] as AiProvider;
    const client = aiClientFor(provider);
    let model = spec.model;
    if (!model) {
      model = provider.preferModel(await client.listModels()) ?? null;
      if (!model) throw new BadRequest(400, `${provider.label} offered no model to use. Pick one in Options.`);
    }
    const extractor = createFieldExtractor({
      fields: spec.fields,
      instructions: spec.instructions,
      onlyListings: spec.onlyListings,
      ai: { client, model, maxPageChars: provider.maxPageChars },
      dates: spec.dates,
    });
    return { extractor, provider: provider.label, model };
  };

  const runCrawl = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    if (!authorized(req, res)) return;
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return sendJson(res, 415, { error: "Send JSON" });
    if (running.size >= maxCrawls) return sendJson(res, 429, { error: "Another crawl is still running. Stop it or wait for it to finish." });

    let request: CrawlRequest;
    let extraction: Awaited<ReturnType<typeof prepareExtractor>> | null = null;
    try {
      request = parseCrawlRequest(await readBody(req, UI_LIMITS.maxBodyBytes));
      if (request.extract) extraction = await prepareExtractor(request.extract);
    } catch (err) {
      if (err instanceof BadRequest) return sendJson(res, err.status, { error: err.message });
      if (err instanceof AiError) return sendJson(res, err.code === "NO_KEY" || err.code === "AUTH" ? 400 : 502, { error: err.message });
      throw err;
    }

    const controller = new AbortController();
    running.add(controller);
    // The browser closing the stream (Stop button, closed tab) ends the crawl
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });

    res.writeHead(200, {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    // Send headers now, so the page knows the crawl started before the first page arrives
    res.flushHeaders();

    // Waits for the socket to drain, so a slow browser slows the crawl
    // instead of piling pages up in memory
    const send = (value: unknown): Promise<void> =>
      new Promise((resolve) => {
        if (res.destroyed || res.writableEnded) return resolve();
        if (res.write(`${JSON.stringify(value)}\n`)) return resolve();
        const done = (): void => {
          res.off("drain", done);
          res.off("close", done);
          resolve();
        };
        res.on("drain", done);
        res.on("close", done);
      });

    // Field extraction runs beside the crawl, two pages at a time, so slow
    // AI answers do not hold up fetching. The AI client paces its own calls.
    const pending: Promise<void>[] = [];
    let active = 0;
    const waiting: (() => void)[] = [];
    const extractFields = (page: CrawledPage): void => {
      if (!extraction) return;
      const { extractor } = extraction;
      const task = (async () => {
        // A finished task hands its slot straight to the next waiting one
        if (active >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
        else active++;
        try {
          if (controller.signal.aborted) return;
          const result = await extractor(page, controller.signal);
          await send({ type: "fields", result });
        } catch (err) {
          if (!(err instanceof AiError && err.code === "ABORTED")) {
            await send({ type: "fields", result: { url: page.finalUrl, values: {}, sources: {}, listing: null, error: (err as Error)?.message ?? String(err) } });
          }
        } finally {
          const next = waiting.shift();
          if (next) next();
          else active--;
        }
      })();
      pending.push(task);
    };

    try {
      await send({ type: "start", url: request.url });
      if (extraction && request.extract) {
        await send({
          type: "extract",
          fields: request.extract.fields,
          provider: extraction.provider,
          model: extraction.model,
          onlyListings: request.extract.onlyListings,
        });
      }
      const summary = await crawl({
        startUrls: [request.url],
        maxDepth: request.depth,
        maxPages: request.maxPages,
        allowSubdomains: request.subdomains,
        render: request.render,
        browserChannel: options.browserChannel,
        userAgent: options.userAgent,
        proxies: options.proxies,
        allowPrivateNetwork: options.allowPrivateNetwork,
        signal: controller.signal,
        onPage: async (page) => {
          await send({ type: "page", page: toUiPage(page) });
          extractFields(page);
        },
        // Old or closed posts mostly link to more of the same through
        // "related posts"; when the page itself states dates outside the
        // filters, its links are not followed
        followLinks:
          request.extract && hasDateFilters(request.extract.dates)
            ? (page) => {
                const spec = request.extract as ExtractRequest;
                const { values } = freeValues(spec.fields, { ...page, links: [], chunks: [], status: 200, lang: "", canonical: null, wordCount: 0, rendered: false, fetchedAt: "" });
                return dateFilterReason(spec.fields, values, spec.dates, localToday()) === null;
              }
            : undefined,
        onIssue: (issue: CrawlIssue) => {
          void send({ type: "issue", issue });
        },
        onLog: (message) => {
          void send({ type: "log", message });
        },
        ...options.crawlOverrides,
      });
      if (pending.length) await send({ type: "log", message: "Crawl finished, extracting the last pages…" });
      await Promise.allSettled(pending);
      await send({ type: "done", summary });
    } catch (err) {
      const known = err instanceof CrawlConfigError || err instanceof RenderUnavailableError;
      await send({ type: "error", message: known ? (err as Error).message : `The crawl failed: ${(err as Error)?.message ?? String(err)}` });
    } finally {
      running.delete(controller);
      res.end();
    }
  };

  const server = http.createServer((req, res) => {
    // A page on another site can point a hostname at 127.0.0.1 (DNS
    // rebinding). Its requests still carry that hostname, so refuse them.
    if (!allowedHost(req.headers.host)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("Unknown host");
      return;
    }
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/" && (req.method === "GET" || req.method === "HEAD")) return servePage(res);
    if (path === "/api/ai" && req.method === "GET") {
      if (authorized(req, res)) aiStatus(res);
      return;
    }
    if (path === "/api/ai/models" && req.method === "GET") {
      if (authorized(req, res)) aiModels(req, res).catch(() => sendJson(res, 500, { error: "Server error" }));
      return;
    }
    if (path === "/api/crawl") {
      if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST" });
      runCrawl(req, res).catch((err: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { error: (err as Error)?.message ?? "Server error" });
        else res.end();
      });
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });
  // Crawls stream for a long time; Node's default request timeout would cut them off
  server.requestTimeout = 0;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    close: async () => {
      for (const c of running) c.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};
