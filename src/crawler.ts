import { chunkMarkdown, type Chunk } from "./chunk.js";
import { extract, ExtractError } from "./extract.js";
import { createFetcher, FetchError, HTML_TYPES, type FetcherOptions } from "./fetcher.js";
import { assertHostAllowed, BlockedAddressError } from "./guard.js";
import { createHostScheduler, createRobots } from "./politeness.js";
import { createProxyPool, NoHealthyProxyError } from "./proxies.js";
import { createRenderer, RenderUnavailableError } from "./render.js";
import { globToRegExp, isInScope, normalizeUrl, type ScopeRules } from "./url.js";
import { DEFAULT_USER_AGENT } from "./version.js";

export type RenderMode = "never" | "auto" | "always";

export interface CrawlOptions {
  /** Where the crawl starts. Their hosts define the crawl scope. */
  startUrls: string[];
  /** Link hops from a start URL. 0 fetches only the start URLs. Default 2. */
  maxDepth?: number;
  /** Pages to save at most. Default 100. */
  maxPages?: number;
  /** Requests in flight at once, across all hosts. Default 4. */
  concurrency?: number;
  /** Least time between requests to the same host, in ms. A larger robots.txt Crawl-delay wins. Default 1000. */
  delayMs?: number;
  /** Also crawl subdomains of the start hosts */
  allowSubdomains?: boolean;
  /** More hosts the crawl may visit */
  extraHosts?: string[];
  /** Globs matched against path and query; when given, only matching pages are crawled */
  include?: string[];
  /** Globs matched against path and query; matching pages are skipped */
  exclude?: string[];
  /** When to use a headless browser. Default "never". */
  render?: RenderMode;
  /** Installed browser for rendering, such as "chrome" or "msedge" */
  browserChannel?: string;
  userAgent?: string;
  /** Proxy URLs to rotate through. Empty means direct connections. */
  proxies?: string[];
  /** Test every proxy before the crawl and drop the dead ones. Default true. */
  checkProxies?: boolean;
  timeoutMs?: number;
  /** Largest page accepted, in bytes. Default 5 MB. */
  maxBytes?: number;
  retries?: number;
  /** Allow localhost and private networks. Off by default; turn on only for your own sites. */
  allowPrivateNetwork?: boolean;
  /** Chunking for RAG. false turns it off. */
  chunk?: { maxChars?: number; overlap?: number } | false;
  /** Stops the crawl; pages already in flight finish first */
  signal?: AbortSignal;
  onPage?: (page: CrawledPage) => void | Promise<void>;
  /**
   * Asked before a page's links are queued; return false to not follow
   * them, for example from an old post whose links lead to more old posts.
   */
  followLinks?: (page: Pick<CrawledPage, "url" | "finalUrl" | "depth" | "title" | "description" | "markdown" | "structured">) => boolean;
  onIssue?: (issue: CrawlIssue) => void;
  onLog?: (message: string) => void;
  /** Test hook passed to the fetcher */
  fetcherOverrides?: Partial<FetcherOptions>;
}

export interface CrawledPage {
  url: string;
  finalUrl: string;
  depth: number;
  status: number;
  title: string;
  description: string;
  lang: string;
  canonical: string | null;
  markdown: string;
  wordCount: number;
  links: string[];
  chunks: Chunk[];
  /** schema.org items embedded in the page as JSON-LD, such as JobPosting or Article */
  structured: Record<string, unknown>[];
  rendered: boolean;
  fetchedAt: string;
}

export type IssueReason = "robots" | "noindex" | "fetch" | "render" | "duplicate" | "extract" | "error";

export interface CrawlIssue {
  url: string;
  depth: number;
  reason: IssueReason;
  code?: string;
  message: string;
}

export interface CrawlSummary {
  pages: number;
  issues: number;
  durationMs: number;
  stoppedBecause: "done" | "maxPages" | "aborted";
}

/** Wraps an error thrown by onPage, such as a full disk, which must stop the crawl */
class OutputFailure extends Error {
  constructor(readonly original: unknown) {
    super((original as Error)?.message ?? String(original));
    this.name = "OutputFailure";
  }
}

export class CrawlConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrawlConfigError";
  }
}

const intInRange = (name: string, value: number | undefined, fallback: number, min: number, max: number): number => {
  const v = value ?? fallback;
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new CrawlConfigError(`${name} must be a whole number from ${min} to ${max}, got ${String(value)}`);
  }
  return v;
};

/** Product token for robots.txt, the part of the user agent before the first "/" or space */
export const agentTokenOf = (userAgent: string): string =>
  (userAgent.split(/[\s/]/)[0] ?? "").replace(/[^a-zA-Z0-9_-]/g, "") || "scraby";

// X-Robots-Tag may hold several directives, some aimed at a named bot ("googlebot: noindex")
const parseXRobotsTag = (value: string | undefined, token: string): { noindex: boolean; nofollow: boolean } => {
  const result = { noindex: false, nofollow: false };
  if (!value) return result;
  for (const part of value.toLowerCase().split(",")) {
    let directive = part.trim();
    const named = /^([a-z0-9_-]+)\s*:\s*(.+)$/.exec(directive);
    if (named && !["unavailable_after"].includes(named[1] as string)) {
      if (named[1] !== token.toLowerCase()) continue;
      directive = (named[2] as string).trim();
    }
    if (directive === "noindex" || directive === "none") result.noindex = true;
    if (directive === "nofollow" || directive === "none") result.nofollow = true;
  }
  return result;
};

/**
 * A host and its www. twin are one site: example.com often redirects to
 * www.example.com or the other way round, and the crawl should follow.
 * IP addresses and localhost have no twin.
 */
export const withWwwTwin = (hostname: string): string[] => {
  const host = hostname.toLowerCase();
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":")) return [host];
  if (host.startsWith("www.")) return [host, host.slice(4)];
  return [host, `www.${host}`];
};

// Links read from one page at most, and links waiting in the queue at most,
// so a page with a million links cannot exhaust memory
const MAX_LINKS_PER_PAGE = 1000;

export const crawl = async (options: CrawlOptions): Promise<CrawlSummary> => {
  const started = Date.now();
  const maxDepth = intInRange("maxDepth", options.maxDepth, 2, 0, 50);
  const maxPages = intInRange("maxPages", options.maxPages, 100, 1, 1_000_000);
  const concurrency = intInRange("concurrency", options.concurrency, 4, 1, 64);
  const delayMs = intInRange("delayMs", options.delayMs, 1000, 0, 600_000);
  const render: RenderMode = options.render ?? "never";
  if (!["never", "auto", "always"].includes(render)) throw new CrawlConfigError(`render must be never, auto or always`);
  const maxQueued = Math.max(10_000, maxPages * 50);

  const starts = options.startUrls.map((u) => {
    const n = normalizeUrl(u);
    if (!n) throw new CrawlConfigError(`Not a valid http or https URL: ${u}`);
    return n;
  });
  if (starts.length === 0) throw new CrawlConfigError("Give at least one start URL");
  for (const start of starts) {
    try {
      assertHostAllowed(new URL(start).hostname, options.allowPrivateNetwork ?? false);
    } catch (err) {
      if (err instanceof BlockedAddressError) {
        throw new CrawlConfigError(
          `${start} points to a local or private address. If this is your own site, allow it with allowPrivateNetwork (--allow-private-network).`,
        );
      }
      throw err;
    }
  }

  const scope: ScopeRules = {
    hosts: new Set([...starts.flatMap((u) => withWwwTwin(new URL(u).hostname)), ...(options.extraHosts ?? []).map((h) => h.toLowerCase())]),
    allowSubdomains: options.allowSubdomains ?? false,
    include: (options.include ?? []).map(globToRegExp),
    exclude: (options.exclude ?? []).map(globToRegExp),
  };

  const userAgent = options.userAgent?.trim() || DEFAULT_USER_AGENT;
  if (/[\r\n]/.test(userAgent)) throw new CrawlConfigError("userAgent must be a single line");
  const token = agentTokenOf(userAgent);
  const log = options.onLog ?? (() => undefined);

  const fetcher = createFetcher({
    userAgent,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes,
    retries: options.retries,
    allowPrivateNetwork: options.allowPrivateNetwork,
    ...options.fetcherOverrides,
  });
  const pool = createProxyPool(options.proxies ?? []);
  const robots = createRobots({ fetcher, agentToken: token, proxyUrl: () => pool.next(), onProxyFailure: pool.reportFailure });
  const scheduler = createHostScheduler();
  const renderer =
    render === "never"
      ? null
      : createRenderer({ fetcher, userAgent, timeoutMs: options.timeoutMs, maxBytes: options.maxBytes, browserChannel: options.browserChannel });

  let saved = 0;
  let issues = 0;
  let inFlight = 0;
  let renderWarned = false;
  let fatal: unknown = null;
  // Errors that must stop the whole crawl. Anything else only affects one page.
  const isFatal = (err: unknown): boolean =>
    err instanceof NoHealthyProxyError || (err instanceof RenderUnavailableError && render === "always") || err instanceof OutputFailure;
  const seen = new Set<string>(starts);
  const queue: { url: string; depth: number; attempts: number }[] = starts.map((url) => ({ url, depth: 0, attempts: 0 }));

  const issue = (i: CrawlIssue): void => {
    issues++;
    options.onIssue?.(i);
  };

  const enqueue = (links: string[], depth: number): void => {
    for (const link of links.slice(0, MAX_LINKS_PER_PAGE)) {
      if (seen.size >= maxQueued) return;
      if (seen.has(link) || !isInScope(link, scope)) continue;
      seen.add(link);
      queue.push({ url: link, depth, attempts: 0 });
    }
  };

  const processOne = async (task: { url: string; depth: number; attempts: number }): Promise<void> => {
    const { url, depth } = task;
    let rules;
    try {
      rules = await robots.rulesFor(url);
    } catch (err) {
      // Every proxy tried for robots.txt failed; put the page back for later
      if (err instanceof FetchError && err.details.proxyFailed && task.attempts < 2) {
        queue.push({ ...task, attempts: task.attempts + 1 });
        return;
      }
      throw err;
    }
    if (!rules.isAllowed(url)) {
      issue({ url, depth, reason: "robots", message: rules.blockedReason ?? "Disallowed by robots.txt" });
      return;
    }

    await scheduler.wait(new URL(url).host, Math.max(delayMs, rules.crawlDelayMs ?? 0));
    const proxyUrl = pool.next();

    let res;
    try {
      res = await fetcher.fetch(url, {
        accept: HTML_TYPES,
        proxyUrl,
        allowRedirect: async (next) => isInScope(next, scope) && (await robots.isAllowed(next)),
      });
      if (proxyUrl) pool.reportSuccess(proxyUrl);
    } catch (err) {
      if (err instanceof FetchError) {
        if (proxyUrl && err.details.proxyFailed) {
          pool.reportFailure(proxyUrl);
          if (task.attempts < 2) {
            queue.push({ ...task, attempts: task.attempts + 1 });
            return;
          }
        }
        issue({ url, depth, reason: "fetch", code: err.code, message: err.message });
        return;
      }
      throw err;
    }

    if (res.finalUrl !== url) {
      // Another task already has this page, so let that one save it
      if (seen.has(res.finalUrl)) {
        issue({ url, depth, reason: "duplicate", message: `Redirects to ${res.finalUrl}, already queued` });
        return;
      }
      seen.add(res.finalUrl);
    }

    let html = res.body;
    let page;
    try {
      page = extract(html, res.finalUrl, token);
    } catch (err) {
      if (err instanceof ExtractError) {
        issue({ url, depth, reason: "extract", code: err.code, message: err.message });
        return;
      }
      throw err;
    }
    let rendered = false;

    if (renderer && (render === "always" || page.looksClientRendered)) {
      try {
        html = await renderer.render(res.finalUrl, {
          proxyUrl,
          allowRedirect: async (next) => isInScope(next, scope) && (await robots.isAllowed(next)),
        });
        page = extract(html, res.finalUrl, token);
        rendered = true;
      } catch (err) {
        if (err instanceof RenderUnavailableError) {
          if (render === "always") throw err;
          if (!renderWarned) log(`Rendering skipped: ${err.message}`);
          renderWarned = true;
        } else {
          issue({ url, depth, reason: "render", code: (err as FetchError).code, message: (err as Error).message });
        }
      }
    }

    const header = parseXRobotsTag(res.headers["x-robots-tag"], token);
    const noindex = page.robots.noindex || header.noindex;
    const nofollow = page.robots.nofollow || header.nofollow;

    const follow = (): boolean => {
      if (!options.followLinks) return true;
      try {
        return options.followLinks({
          url,
          finalUrl: res.finalUrl,
          depth,
          title: page.title,
          description: page.description,
          markdown: page.markdown,
          structured: page.structured,
        });
      } catch {
        return true;
      }
    };
    if (!nofollow && depth < maxDepth && follow()) enqueue(page.links, depth + 1);
    if (noindex) {
      issue({ url, depth, reason: "noindex", message: "Page asks not to be indexed" });
      return;
    }
    if (saved >= maxPages) return;
    saved++;

    const chunks = options.chunk === false ? [] : chunkMarkdown(page.markdown, options.chunk || {});
    const crawled: CrawledPage = {
      url,
      finalUrl: res.finalUrl,
      depth,
      status: res.status,
      title: page.title,
      description: page.description,
      lang: page.lang,
      canonical: page.canonical,
      markdown: page.markdown,
      wordCount: page.wordCount,
      links: page.links,
      chunks,
      structured: page.structured,
      rendered,
      fetchedAt: new Date().toISOString(),
    };
    try {
      await options.onPage?.(crawled);
    } catch (err) {
      throw new OutputFailure(err);
    }
  };

  let stoppedBecause: CrawlSummary["stoppedBecause"] = "done";
  try {
    if (pool.size > 0 && options.checkProxies !== false) {
      log(`Checking ${pool.size} proxies`);
      const status = await pool.checkHealth(fetcher, starts[0] as string);
      const alive = status.filter((s) => s.alive).length;
      log(`${alive} of ${pool.size} proxies work`);
      if (alive === 0) throw new NoHealthyProxyError();
    }

    const running = new Set<Promise<void>>();
    for (;;) {
      if (fatal) break;
      if (options.signal?.aborted) {
        stoppedBecause = "aborted";
        break;
      }
      if (saved >= maxPages) {
        stoppedBecause = "maxPages";
        break;
      }
      // Start work while there is room. Pages in flight count against
      // maxPages so the crawl does not fetch far more than it can save.
      while (running.size < concurrency && queue.length > 0 && saved + inFlight < maxPages) {
        const task = queue.shift() as { url: string; depth: number; attempts: number };
        inFlight++;
        const p: Promise<void> = processOne(task)
          .catch((err: unknown) => {
            if (isFatal(err)) {
              fatal ??= err instanceof OutputFailure ? err.original : err;
              return;
            }
            // One bad page never stops the crawl
            issue({ url: task.url, depth: task.depth, reason: "error", message: (err as Error)?.message ?? String(err) });
          })
          .finally(() => {
            inFlight--;
            running.delete(p);
          });
        running.add(p);
      }
      if (running.size === 0) break;
      await Promise.race(running);
    }
    await Promise.all(running);
    if (fatal) throw fatal;
  } finally {
    await renderer?.close();
    await fetcher.close();
  }

  return { pages: saved, issues, durationMs: Date.now() - started, stoppedBecause };
};
