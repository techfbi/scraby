import { FetchError, type Fetcher } from "./fetcher.js";

/**
 * Optional JavaScript rendering with Playwright.
 *
 * The browser never touches the network by itself. Every request it makes is
 * intercepted and answered through the scraby fetcher, so the same address
 * guard, size limits, redirect checks and proxy rules apply to rendered pages.
 * Only GET requests are allowed, so a page cannot make the crawler submit
 * forms or call APIs that change data.
 */

// Small structural types so the public API does not depend on Playwright types
interface PwRequest {
  url: () => string;
  method: () => string;
  resourceType: () => string;
  isNavigationRequest: () => boolean;
  frame: () => unknown;
}
interface PwRoute {
  request: () => PwRequest;
  abort: (code?: string) => Promise<void>;
  fulfill: (r: { status: number; headers: Record<string, string>; body: Buffer }) => Promise<void>;
}
interface PwPage {
  goto: (url: string, o: { waitUntil: string; timeout: number }) => Promise<unknown>;
  waitForLoadState: (state: string, o: { timeout: number }) => Promise<void>;
  content: () => Promise<string>;
  mainFrame: () => unknown;
  close: () => Promise<void>;
}
interface PwContext {
  route: (pattern: string, handler: (route: PwRoute) => Promise<void>) => Promise<void>;
  routeWebSocket?: (pattern: RegExp, handler: (ws: { close: () => Promise<void> }) => void) => Promise<void>;
  newPage: () => Promise<PwPage>;
  close: () => Promise<void>;
}
interface PwBrowser {
  newContext: (o: Record<string, unknown>) => Promise<PwContext>;
  close: () => Promise<void>;
}
interface PwModule {
  chromium: { launch: (o: Record<string, unknown>) => Promise<PwBrowser> };
}

export class RenderUnavailableError extends Error {
  readonly code = "SCRABY_NO_BROWSER";
  constructor(detail: string) {
    super(
      `JavaScript rendering needs Playwright. Install it with "npm i playwright" and "npx playwright install chromium", ` +
        `or pass a browser channel such as "chrome". (${detail})`,
    );
    this.name = "RenderUnavailableError";
  }
}

export interface RendererOptions {
  fetcher: Fetcher;
  userAgent: string;
  timeoutMs?: number;
  maxBytes?: number;
  /** Installed browser to use instead of the Playwright download, for example "chrome" or "msedge" */
  browserChannel?: string;
  /** Most requests one page may make while rendering. Default 150. */
  maxRequests?: number;
  /** Load a specific module, used by tests */
  loadModule?: () => Promise<PwModule>;
}

export interface RenderCall {
  proxyUrl?: string;
  /** Checks redirects of the page itself, for example to keep it inside the crawl */
  allowRedirect?: (url: string) => boolean | Promise<boolean>;
}

export interface Renderer {
  render: (url: string, call?: RenderCall) => Promise<string>;
  close: () => Promise<void>;
}

// Subresources that add weight but never text
const SKIPPED_TYPES = new Set(["image", "media", "font", "manifest", "texttrack", "eventsource", "websocket", "ping"]);

const loadPlaywright = async (): Promise<PwModule> => {
  const errors: string[] = [];
  for (const name of ["playwright", "playwright-core"]) {
    try {
      return (await import(name)) as PwModule;
    } catch (err) {
      errors.push(`${name}: ${(err as Error).message.split("\n")[0]}`);
    }
  }
  throw new RenderUnavailableError(errors.join("; "));
};

export const createRenderer = (options: RendererOptions): Renderer => {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  // Whole page budget: the document plus scripts, styles and data it loads
  const totalBytes = maxBytes * 4;
  const maxRequests = options.maxRequests ?? 150;
  let browserPromise: Promise<PwBrowser> | null = null;

  const browser = (): Promise<PwBrowser> => {
    if (!browserPromise) {
      browserPromise = (async () => {
        const pw = await (options.loadModule ?? loadPlaywright)();
        try {
          return await pw.chromium.launch({
            headless: true,
            channel: options.browserChannel,
            args: [
              // Stop WebRTC from revealing the real IP behind a proxy
              "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
              "--webrtc-ip-handling-policy=disable_non_proxied_udp",
              "--dns-prefetch-disable",
              "--disable-background-networking",
            ],
          });
        } catch (err) {
          throw new RenderUnavailableError((err as Error).message.split("\n")[0] ?? "launch failed");
        }
      })();
      // Let a later call try again after a failed launch
      browserPromise.catch(() => {
        browserPromise = null;
      });
    }
    return browserPromise;
  };

  const render = async (url: string, call: RenderCall = {}): Promise<string> => {
    const b = await browser();
    const context = await b.newContext({
      userAgent: options.userAgent,
      serviceWorkers: "block",
      acceptDownloads: false,
      bypassCSP: false,
      javaScriptEnabled: true,
    });
    let page: PwPage | null = null;
    try {
      await context.routeWebSocket?.(/.*/, (ws) => {
        void ws.close();
      });

      let mainFrame: unknown = null;
      let navigated = false;

      // Budgets for everything one page may pull in, so a page cannot make the
      // crawler download without end through scripts it loads
      let requests = 0;
      let bytes = 0;

      const handle = async (route: PwRoute): Promise<void> => {
        const req = route.request();
        const reqUrl = req.url();

        if (!/^https?:/i.test(reqUrl)) return route.abort("blockedbyclient");
        if (req.method() !== "GET" || SKIPPED_TYPES.has(req.resourceType())) return route.abort("blockedbyclient");

        const isMainNavigation = req.isNavigationRequest() && req.frame() === mainFrame && !navigated;
        if (req.isNavigationRequest()) {
          // Only the first top level navigation is allowed, so the page cannot leave.
          // Frames are refused. A later top level navigation gets 204 No Content,
          // which keeps the browser on the current page instead of showing an error page.
          if (req.frame() !== mainFrame) return route.abort("blockedbyclient");
          if (navigated) return route.fulfill({ status: 204, headers: {}, body: Buffer.alloc(0) });
          navigated = true;
        }

        if (++requests > maxRequests || bytes >= totalBytes) return route.abort("blockedbyclient");

        try {
          const res = await options.fetcher.fetch(reqUrl, {
            accept: ["*/*"],
            maxBytes: Math.min(maxBytes, totalBytes - bytes),
            proxyUrl: call.proxyUrl,
            noRetry: !isMainNavigation,
            // The page itself must stay inside the crawl, like any other fetch
            allowRedirect: isMainNavigation ? call.allowRedirect : undefined,
          });
          bytes += res.bytes.length;
          // Redirects were already followed and checked by the fetcher
          await route.fulfill({ status: res.status, headers: res.headers, body: res.bytes });
        } catch (err) {
          if (err instanceof FetchError && err.code === "HTTP_STATUS" && err.details.status) {
            await route.fulfill({ status: err.details.status, headers: {}, body: Buffer.alloc(0) });
            return;
          }
          await route.abort("blockedbyclient");
        }
      };

      await context.route("**/*", async (route) => {
        // Errors here, for example when the page closed mid request, must not escape
        await handle(route).catch(() => route.abort().catch(() => undefined));
      });

      page = await context.newPage();
      mainFrame = page.mainFrame();
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      // Give scripts a short moment to fetch data; a busy page is still read
      await page.waitForLoadState("networkidle", { timeout: Math.min(5000, timeoutMs) }).catch(() => undefined);

      const html = await page.content();
      if (Buffer.byteLength(html) > maxBytes) {
        throw new FetchError("TOO_LARGE", `Rendered page ${url} is larger than ${maxBytes} bytes`, { url });
      }
      return html;
    } catch (err) {
      if (err instanceof FetchError || err instanceof RenderUnavailableError) throw err;
      const message = (err as Error).message.split("\n")[0] ?? "render failed";
      throw new FetchError(/timeout/i.test(message) ? "TIMEOUT" : "NETWORK", `Render failed for ${url}: ${message}`, { url });
    } finally {
      await page?.close().catch(() => undefined);
      await context.close().catch(() => undefined);
    }
  };

  return {
    render,
    close: async () => {
      if (!browserPromise) return;
      const b = await browserPromise.catch(() => null);
      browserPromise = null;
      await b?.close().catch(() => undefined);
    },
  };
};
