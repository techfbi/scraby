import http from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EXIT, runCli } from "../src/cli-core.js";
import { escapeHtml, renderMarkdown } from "../src/ui/markdown.js";
import { parseCrawlRequest, startUiServer, type UiServer } from "../src/ui/server.js";
import { html, startServer, type TestServer } from "./helpers/server.js";

const words = "Plenty of words so the page counts as real content. ".repeat(8);
const article = (title: string, links: string[], head = "") =>
  html(
    `<html><head><title>${title}</title>${head}</head><body><main><h1>${title}</h1><p>${words}</p>` +
      `<p>Inline <code>&lt;b&gt;</code> and raw &lt;script&gt;alert(1)&lt;/script&gt; text.</p>` +
      `${links.map((l) => `<a href="${l}">${l}</a>`).join(" ")}</main></body></html>`,
  );

let site: TestServer;
let ui: UiServer | null = null;

beforeAll(async () => {
  site = await startServer({
    "/": article("Home", ["/a", "/private"]),
    "/a": article("Page A", []),
    "/private": article("Private", [], `<meta name="robots" content="noindex">`),
    "/slow": (_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<main><p>${words}</p></main>`);
      }, 3000);
    },
  });
});
afterAll(async () => {
  await site.close();
});
afterEach(async () => {
  await ui?.close();
  ui = null;
});

const start = async (extra: Parameters<typeof startUiServer>[0] = {}) => {
  ui = await startUiServer({ allowPrivateNetwork: true, crawlOverrides: { delayMs: 0 }, ...extra });
  const page = await fetch(ui.url).then((r) => r.text());
  const token = /var TOKEN = "([^"]+)"/.exec(page)?.[1] as string;
  return { server: ui, token };
};

const post = (url: string, token: string | null, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  fetch(`${url}api/crawl`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-scraby-token": token } : {}), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal,
  });

const events = async (res: Response) =>
  (await res.text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { type: string; page?: Record<string, unknown>; issue?: { reason: string }; summary?: { pages: number } });

describe("renderMarkdown", () => {
  it("shows raw HTML as text instead of running it", () => {
    const out = renderMarkdown('Hello <script>alert(1)</script> <img src=x onerror="alert(2)">\n\n<div onclick="x()">block</div>');
    expect(out).not.toMatch(/<script|<img|<div|onerror="|onclick="/i);
    expect(out).toContain("&lt;script&gt;");
  });

  it("keeps web and mail links, opening outside the interface, and drops other schemes", () => {
    const out = renderMarkdown("[ok](https://example.com/a) [mail](mailto:a@b.c) [bad](javascript:alert(1)) [data](data:text/html,x)");
    expect(out).toContain('<a href="https://example.com/a" target="_blank" rel="noopener noreferrer nofollow">ok</a>');
    expect(out).toContain('href="mailto:a@b.c"');
    expect(out).not.toMatch(/javascript:|data:text/);
    expect(out).toContain("bad");
  });

  it("keeps only http and https images and escapes attributes", () => {
    const out = renderMarkdown('![a "quoted" alt](https://example.com/i.png) ![x](data:image/png;base64,AAAA)');
    expect(out).toContain('<img src="https://example.com/i.png" alt="a &quot;quoted&quot; alt" loading="lazy" referrerpolicy="no-referrer">');
    expect(out).not.toContain("data:image");
  });

  it("escapes code", () => {
    expect(renderMarkdown("```\n<b>bold</b>\n```")).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});

describe("parseCrawlRequest", () => {
  it("fills in defaults and adds https to a bare domain", () => {
    expect(parseCrawlRequest(JSON.stringify({ url: " example.com/docs " }))).toEqual({
      url: "https://example.com/docs",
      depth: 2,
      maxPages: 50,
      subdomains: false,
      render: "never",
    });
  });

  it("rejects bad input with a clear message", () => {
    expect(() => parseCrawlRequest("not json")).toThrow(/JSON/);
    expect(() => parseCrawlRequest(JSON.stringify({ url: "" }))).toThrow(/Paste a link/);
    expect(() => parseCrawlRequest(JSON.stringify({ url: "a.com", depth: 9 }))).toThrow(/depth/);
    expect(() => parseCrawlRequest(JSON.stringify({ url: "a.com", maxPages: 501 }))).toThrow(/maxPages/);
    expect(() => parseCrawlRequest(JSON.stringify({ url: "a.com", render: "maybe" }))).toThrow(/render/);
  });
});

describe("ui server", () => {
  it("serves the page with a strict CSP whose nonce matches the script", async () => {
    const { server } = await start();
    const res = await fetch(server.url);
    const body = await res.text();
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(res.status).toBe(200);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(nonce).toBeTruthy();
    expect(body).toContain(`<script nonce="${nonce}">`);
    expect(body).not.toMatch(/__NONCE__|__TOKEN__|__VERSION__/);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("refuses requests for any other host name (DNS rebinding)", async () => {
    const { server } = await start();
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: server.port, path: "/", headers: { host: `attacker.example:${server.port}` } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it("refuses crawl requests without the token, from other sites, or not in JSON", async () => {
    const { server, token } = await start();
    expect((await post(server.url, null, { url: site.url })).status).toBe(403);
    expect((await post(server.url, "wrong-token-wrong-token-wrong-tok", { url: site.url })).status).toBe(403);
    expect((await post(server.url, token, { url: site.url }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post(server.url, token, "url=x", { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    expect((await fetch(`${server.url}api/crawl`)).status).toBe(405);
    expect((await fetch(`${server.url}nope`)).status).toBe(404);
    expect(site.hits.length).toBe(0);
  });

  it("streams pages rendered to safe HTML, then a summary", async () => {
    const { server, token } = await start();
    const res = await post(server.url, token, { url: `${site.url}/`, depth: 1, maxPages: 10 });
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const list = await events(res);

    const pages = list.filter((e) => e.type === "page").map((e) => e.page as Record<string, string>);
    expect(pages.map((p) => p.title).sort()).toEqual(["Home", "Page A"]);
    const home = pages.find((p) => p.title === "Home") as Record<string, string>;
    expect(home.html).toContain("<h1>Home</h1>");
    expect(home.html).not.toContain("<script>");
    expect(home.html).toContain("&lt;script&gt;");
    expect(home.markdown).toContain("# Home");

    expect(list.some((e) => e.type === "issue" && e.issue?.reason === "noindex")).toBe(true);
    expect(list.at(-1)).toMatchObject({ type: "done", summary: { pages: 2 } });
  });

  it("reports a start URL it cannot crawl as an error event", async () => {
    const { server, token } = await start({ allowPrivateNetwork: false });
    const list = await events(await post(server.url, token, { url: `${site.url}/` }));
    expect(list).toEqual([
      expect.objectContaining({ type: "start" }),
      expect.objectContaining({ type: "error", message: expect.stringMatching(/private address/) }),
    ]);
  });

  it("stops the crawl when the browser closes the stream, freeing the slot", async () => {
    const { server, token } = await start({ maxConcurrentCrawls: 1 });
    const controller = new AbortController();
    const first = await post(server.url, token, { url: `${site.url}/slow`, depth: 0 }, {}, controller.signal);
    expect(first.status).toBe(200);
    expect((await post(server.url, token, { url: `${site.url}/a`, depth: 0 })).status).toBe(429);

    controller.abort();
    let status = 0;
    for (let i = 0; i < 40 && status !== 200; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const res = await post(server.url, token, { url: `${site.url}/a`, depth: 0 });
      status = res.status;
      await res.body?.cancel();
    }
    expect(status).toBe(200);
  });
});

describe("scraby ui", () => {
  it("starts the server, opens the browser and stops on abort", async () => {
    const out: string[] = [];
    const opened: string[] = [];
    const controller = new AbortController();
    const running = runCli(["ui", "--port", "0"], {
      out: (l) => out.push(l),
      err: () => undefined,
      env: {},
      signal: controller.signal,
      openUrl: (u) => opened.push(u),
    });
    for (let i = 0; i < 50 && opened.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(out[0]).toContain(opened[0]);
    expect((await fetch(opened[0] as string)).status).toBe(200);

    controller.abort();
    expect(await running).toBe(EXIT.ok);
    await expect(fetch(opened[0] as string)).rejects.toThrow();
  });

  it("does not open the browser with --no-open", async () => {
    const opened: string[] = [];
    const out: string[] = [];
    const controller = new AbortController();
    const running = runCli(["ui", "--port", "0", "--no-open"], {
      out: (l) => out.push(l),
      err: () => undefined,
      env: {},
      signal: controller.signal,
      openUrl: (u) => opened.push(u),
    });
    for (let i = 0; i < 50 && out.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    expect(await running).toBe(EXIT.ok);
    expect(opened).toEqual([]);
    expect(out[0]).toMatch(/scraby web interface: http:\/\/127\.0\.0\.1:\d+\//);
  });
});
