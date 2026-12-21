import robotsParser from "robots-parser";
import { FetchError, type Fetcher } from "./fetcher.js";

/**
 * robots.txt rules for one site, following RFC 9309:
 * a missing file (4xx) allows everything, a server error or an unreachable
 * file blocks everything for that site, because we cannot know the rules.
 */
export interface SiteRules {
  isAllowed: (url: string) => boolean;
  /** Crawl-delay for our agent in milliseconds, already capped */
  crawlDelayMs: number | null;
  sitemaps: string[];
  /** Why everything is blocked, when it is */
  blockedReason?: string;
}

export interface RobotsOptions {
  fetcher: Fetcher;
  /** Product token matched against User-agent lines, for example "scraby" */
  agentToken: string;
  /** Largest crawl delay we honour, in milliseconds */
  maxCrawlDelayMs?: number;
  proxyUrl?: () => string | undefined;
  /** Told when a proxy fails while fetching robots.txt */
  onProxyFailure?: (proxyUrl: string) => void;
}

// RFC 9309 says crawlers must read at least 500 KiB of a robots.txt file
const ROBOTS_MAX_BYTES = 512 * 1024;

const allowAll = (): SiteRules => ({ isAllowed: () => true, crawlDelayMs: null, sitemaps: [] });
const blockAll = (reason: string): SiteRules => ({
  isAllowed: () => false,
  crawlDelayMs: null,
  sitemaps: [],
  blockedReason: reason,
});

export interface Robots {
  rulesFor: (url: string) => Promise<SiteRules>;
  isAllowed: (url: string) => Promise<boolean>;
}

export const createRobots = (options: RobotsOptions): Robots => {
  const cache = new Map<string, Promise<SiteRules>>();
  const maxDelay = options.maxCrawlDelayMs ?? 30_000;

  const load = async (origin: string, attempt = 0): Promise<SiteRules> => {
    const robotsUrl = `${origin}/robots.txt`;
    // Picked outside the try, so "no working proxy left" stops the crawl
    // instead of looking like a site that blocks us
    const proxyUrl = options.proxyUrl?.();
    try {
      const res = await options.fetcher.fetch(robotsUrl, {
        accept: ["text/plain", "text/html", "application/octet-stream", ""],
        maxBytes: ROBOTS_MAX_BYTES,
        proxyUrl,
        // A single timeout or server error would otherwise close the whole
        // site for this crawl, so robots.txt gets the usual retries
        noRetry: Boolean(proxyUrl),
      });
      const robot = robotsParser(res.finalUrl, res.body);
      const delay = robot.getCrawlDelay(options.agentToken);
      return {
        // robots-parser returns undefined for URLs on another origin. After a
        // cross origin redirect of robots.txt that would mean "unknown", so
        // check against the robots URL origin instead.
        isAllowed: (url) => {
          const target = new URL(url);
          const asRobotsOrigin = new URL(target.pathname + target.search, res.finalUrl).toString();
          return robot.isAllowed(asRobotsOrigin, options.agentToken) !== false;
        },
        crawlDelayMs: typeof delay === "number" && delay > 0 ? Math.min(delay * 1000, maxDelay) : null,
        sitemaps: robot.getSitemaps(),
      };
    } catch (err) {
      if (err instanceof FetchError) {
        // A broken proxy says nothing about the site. Try another proxy, and
        // if that keeps failing, throw so the result is not cached.
        if (proxyUrl && err.details.proxyFailed) {
          options.onProxyFailure?.(proxyUrl);
          if (attempt < 2) return load(origin, attempt + 1);
          throw err;
        }
        const status = err.details.status ?? 0;
        if (err.code === "HTTP_STATUS" && status >= 400 && status < 500 && status !== 429) return allowAll();
        if (err.code === "UNSUPPORTED_TYPE") return allowAll();
        if (err.code === "TOO_LARGE") return blockAll("robots.txt is too large to read");
        if (err.code === "BLOCKED_ADDRESS") return blockAll(err.message);
        return blockAll(`robots.txt unavailable (${err.code}${status ? ` ${status}` : ""})`);
      }
      return blockAll(`robots.txt unavailable: ${(err as Error)?.message ?? String(err)}`);
    }
  };

  const rulesFor = (url: string): Promise<SiteRules> => {
    const origin = new URL(url).origin;
    let rules = cache.get(origin);
    if (!rules) {
      rules = load(origin);
      cache.set(origin, rules);
      // Failures are not remembered, the next page from this site tries again
      rules.catch(() => cache.delete(origin));
    }
    return rules;
  };

  return {
    rulesFor,
    isAllowed: async (url) => (await rulesFor(url)).isAllowed(url),
  };
};

export interface HostScheduler {
  /** Waits until the host may be contacted again, then reserves the slot */
  wait: (host: string, delayMs: number) => Promise<void>;
}

/**
 * Spaces out requests to the same host. Slots are reserved before waiting,
 * so many concurrent callers still queue up one delay apart.
 */
export const createHostScheduler = (
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): HostScheduler => {
  const nextAllowed = new Map<string, number>();
  return {
    wait: async (host, delayMs) => {
      const current = now();
      const slot = Math.max(current, nextAllowed.get(host) ?? 0);
      nextAllowed.set(host, slot + Math.max(0, delayMs));
      if (slot > current) await sleep(slot - current);
    },
  };
};
