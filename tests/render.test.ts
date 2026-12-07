import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFetcher, type Fetcher } from "../src/fetcher.js";
import { createRenderer, RenderUnavailableError, type Renderer } from "../src/render.js";
import { html, startConnectProxy, startServer, type TestProxy, type TestServer } from "./helpers/server.js";

// Uses an installed Chrome through playwright-core. Set SCRABY_TEST_BROWSER_CHANNEL
// to change it. Browser tests are skipped when no browser can start.
const CHANNEL = process.env.SCRABY_TEST_BROWSER_CHANNEL ?? "chrome";

let site: TestServer;
let proxy: TestProxy;
let fetcher: Fetcher;
let renderer: Renderer;
let available = true;
let posted = 0;

beforeAll(async () => {
  site = await startServer({
    "/app": html(`<!doctype html><html><head><title>App</title></head><body><div id="root"></div>
      <script src="/app.js"></script></body></html>`),
    "/app.js": (_req, res) => {
      res.writeHead(200, { "content-type": "application/javascript" });
      res.end(`fetch("/data.json").then(r => r.json()).then(d => {
        document.getElementById("root").innerHTML = "<main><h1>" + d.title + "</h1></main>";
      });
      fetch("/api", { method: "POST", body: "x" }).catch(() => {});
      fetch("http://169.254.169.254/latest/meta-data/").then(() => { document.title = "LEAKED"; }).catch(() => {});`);
    },
    "/data.json": (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ title: "Rendered by JavaScript" }));
    },
    "/api": (req, res) => {
      if (req.method === "POST") posted++;
      res.writeHead(200);
      res.end();
    },
    "/runaway": html(`<p>stay</p><script>setTimeout(() => { location.href = "http://169.254.169.254/"; }, 10);</script>`),
  });
  proxy = await startConnectProxy(site.port);

  // site.test looks like a public host to the guard; the test proxy delivers it
  // to the local server. The guard stays fully on for everything else.
  fetcher = createFetcher({
    userAgent: "scraby/test",
    timeoutMs: 3000,
    retries: 0,
    resolver: (host, _o, cb) =>
      host === "site.test"
        ? cb(null, [{ address: "93.184.216.34", family: 4 }])
        : cb(Object.assign(new Error("not found"), { code: "ENOTFOUND" }), []),
  });
  renderer = createRenderer({ fetcher, userAgent: "scraby/test", browserChannel: CHANNEL, timeoutMs: 15_000 });

  try {
    await renderer.render("http://site.test/app", { proxyUrl: proxy.url });
  } catch (err) {
    if (err instanceof RenderUnavailableError) available = false;
  }
});

afterAll(async () => {
  await renderer?.close();
  await fetcher?.close();
  await proxy?.close();
  await site?.close();
});

describe("renderer", () => {
  it("reports a clear error when Playwright is missing", async () => {
    const r = createRenderer({
      fetcher,
      userAgent: "x",
      loadModule: async () => {
        throw new RenderUnavailableError("not installed");
      },
    });
    await expect(r.render("http://site.test/app")).rejects.toBeInstanceOf(RenderUnavailableError);
  });

  it("renders JavaScript pages with every request going through the fetcher", async (ctx) => {
    if (!available) ctx.skip();
    const out = await renderer.render("http://site.test/app", { proxyUrl: proxy.url });
    expect(out).toContain("Rendered by JavaScript");
    expect(proxy.connects.every((c) => c.startsWith("site.test"))).toBe(true);
  });

  it("never sends POST requests and never reaches cloud metadata", async (ctx) => {
    if (!available) ctx.skip();
    const out = await renderer.render("http://site.test/app", { proxyUrl: proxy.url });
    expect(posted).toBe(0);
    expect(out).not.toContain("LEAKED");
    expect(proxy.connects.some((c) => c.includes("169.254"))).toBe(false);
  });

  it("stops scripts from navigating the page somewhere else", async (ctx) => {
    if (!available) ctx.skip();
    const out = await renderer.render("http://site.test/runaway", { proxyUrl: proxy.url });
    expect(out).toContain("stay");
    expect(proxy.connects.some((c) => c.includes("169.254"))).toBe(false);
  });

  it("refuses to open internal addresses at all", async (ctx) => {
    if (!available) ctx.skip();
    await expect(renderer.render(`${site.url}/app`)).rejects.toMatchObject({ name: "FetchError" });
  });
});
