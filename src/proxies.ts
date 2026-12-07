import { redactProxy, type Fetcher } from "./fetcher.js";

export class NoHealthyProxyError extends Error {
  readonly code = "SCRABY_NO_PROXY";
  constructor() {
    super("Every proxy has failed. Stopping instead of falling back to a direct connection, which would expose your own IP.");
    this.name = "NoHealthyProxyError";
  }
}

export interface ParsedProxies {
  proxies: string[];
  /** Problems found, with line numbers. Never includes credentials. */
  errors: string[];
}

/**
 * Reads a proxy list, one per line. Accepted forms:
 *   http://host:port, https://user:pass@host:port, host:port, host:port:user:pass
 * Blank lines and lines starting with # are ignored.
 */
export const parseProxyList = (text: string): ParsedProxies => {
  const proxies: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  text.split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) return;
    const lineNo = index + 1;

    let candidate = line;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) {
      const parts = line.split(":");
      if (parts.length === 2) candidate = `http://${parts[0]}:${parts[1]}`;
      else if (parts.length === 4)
        candidate = `http://${encodeURIComponent(parts[2] ?? "")}:${encodeURIComponent(parts[3] ?? "")}@${parts[0]}:${parts[1]}`;
      else {
        errors.push(`line ${lineNo}: expected host:port or host:port:user:pass`);
        return;
      }
    }

    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      errors.push(`line ${lineNo}: not a valid proxy address`);
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      errors.push(`line ${lineNo}: unsupported proxy type "${url.protocol.replace(":", "")}", use http or https`);
      return;
    }
    if (!url.hostname) {
      errors.push(`line ${lineNo}: proxy needs a host`);
      return;
    }
    if (url.pathname !== "/" || url.search || url.hash) {
      errors.push(`line ${lineNo}: proxy address must not have a path or query`);
      return;
    }
    const clean = url.toString().replace(/\/$/, "");
    if (!seen.has(clean)) {
      seen.add(clean);
      proxies.push(clean);
    }
  });

  return { proxies, errors };
};

export interface ProxyStatus {
  proxy: string;
  alive: boolean;
  failures: number;
  successes: number;
}

export interface ProxyPool {
  /** Next live proxy in turn, or undefined when the pool is empty (direct mode) */
  next: () => string | undefined;
  reportSuccess: (proxy: string) => void;
  reportFailure: (proxy: string) => void;
  /** Tries every proxy once and removes the ones that fail */
  checkHealth: (fetcher: Fetcher, testUrl: string) => Promise<ProxyStatus[]>;
  /** Status with credentials hidden, safe to print */
  status: () => ProxyStatus[];
  readonly size: number;
}

export const createProxyPool = (proxies: string[], options: { maxFailures?: number } = {}): ProxyPool => {
  const maxFailures = options.maxFailures ?? 3;
  const entries = proxies.map((proxy) => ({ proxy, alive: true, failures: 0, successes: 0 }));
  let cursor = 0;

  const find = (proxy: string) => entries.find((e) => e.proxy === proxy);

  const next = (): string | undefined => {
    if (entries.length === 0) return undefined;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[(cursor + i) % entries.length];
      if (entry?.alive) {
        cursor = (cursor + i + 1) % entries.length;
        return entry.proxy;
      }
    }
    throw new NoHealthyProxyError();
  };

  const reportSuccess = (proxy: string): void => {
    const entry = find(proxy);
    if (!entry) return;
    entry.successes++;
    // Consecutive failures matter, a success clears them
    entry.failures = 0;
  };

  const reportFailure = (proxy: string): void => {
    const entry = find(proxy);
    if (!entry) return;
    entry.failures++;
    if (entry.failures >= maxFailures) entry.alive = false;
  };

  const status = (): ProxyStatus[] =>
    entries.map((e) => ({ proxy: redactProxy(e.proxy), alive: e.alive, failures: e.failures, successes: e.successes }));

  const checkHealth = async (fetcher: Fetcher, testUrl: string): Promise<ProxyStatus[]> => {
    await Promise.all(
      entries.map(async (entry) => {
        try {
          await fetcher.fetch(testUrl, { proxyUrl: entry.proxy, noRetry: true, accept: ["text/html", "text/plain", "application/xhtml+xml", "application/json", ""] });
          entry.successes++;
        } catch (err) {
          // Only a proxy fault removes the proxy. A 404 from the target
          // still proves the proxy works.
          const e = err as { code?: string; details?: { proxyFailed?: boolean } };
          if (e.details?.proxyFailed || e.code === "TIMEOUT") entry.alive = false;
          else entry.successes++;
        }
      }),
    );
    return status();
  };

  return {
    next,
    reportSuccess,
    reportFailure,
    checkHealth,
    status,
    get size() {
      return entries.length;
    },
  };
};
