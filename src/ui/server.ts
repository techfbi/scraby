import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { crawl, CrawlConfigError, type CrawledPage, type CrawlIssue, type CrawlOptions, type RenderMode } from "../crawler.js";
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
  /** Test hook, merged into every crawl */
  crawlOverrides?: Partial<CrawlOptions>;
}

export interface UiServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

export const UI_LIMITS = { maxDepth: 5, maxPages: 500, maxBodyBytes: 16 * 1024 } as const;

interface CrawlRequest {
  url: string;
  depth: number;
  maxPages: number;
  subdomains: boolean;
  render: RenderMode;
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
  };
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

  const runCrawl = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    if (!sameToken(req.headers["x-scraby-token"], tokenBytes)) return sendJson(res, 403, { error: "Missing or wrong token. Reload the page." });
    const site = req.headers["sec-fetch-site"];
    if (site && site !== "same-origin") return sendJson(res, 403, { error: "Cross-site requests are not allowed" });
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return sendJson(res, 415, { error: "Send JSON" });
    if (running.size >= maxCrawls) return sendJson(res, 429, { error: "Another crawl is still running. Stop it or wait for it to finish." });

    let request: CrawlRequest;
    try {
      request = parseCrawlRequest(await readBody(req, UI_LIMITS.maxBodyBytes));
    } catch (err) {
      if (err instanceof BadRequest) return sendJson(res, err.status, { error: err.message });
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

    try {
      await send({ type: "start", url: request.url });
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
        },
        onIssue: (issue: CrawlIssue) => {
          void send({ type: "issue", issue });
        },
        onLog: (message) => {
          void send({ type: "log", message });
        },
        ...options.crawlOverrides,
      });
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
