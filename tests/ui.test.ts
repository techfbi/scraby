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

const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

let site: TestServer;
let ui: UiServer | null = null;

beforeAll(async () => {
  site = await startServer({
    "/": article("Home", ["/a", "/private"]),
    "/a": article("Page A", []),
    "/private": article("Private", [], `<meta name="robots" content="noindex">`),
    "/jobs/": article("All opportunities", ["/jobs/fellowship"], ld({ "@type": "CollectionPage", name: "All" })),
    "/jobs/fellowship": article(
      "Media Fellowship 2027",
      [],
      ld({ "@graph": [{ "@type": "WebPage" }, { "@type": "Article", headline: "Media Fellowship 2027", datePublished: "2026-12-10T08:00:00+00:00" }] }),
    ),
    "/jobs/old-post": article("Award 2013", ["/jobs/older"], ld({ "@type": "Article", headline: "Award 2013", datePublished: "2013-04-02T08:00:00+00:00" })),
    "/jobs/older": article("Award 2012", [], ld({ "@type": "Article", headline: "Award 2012", datePublished: "2012-03-01" })),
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
      extract: null,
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

  it("serves a client script that parses and has every placeholder filled", async () => {
    const { uiPage } = await import("../src/ui/page.js");
    const html = uiPage({ nonce: "abc", token: "tok", version: "9.9.9" });
    const script = html.split('<script nonce="abc">')[1]?.split("</script>")[0] ?? "";
    expect(script.length).toBeGreaterThan(1000);
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('var TOKEN = "tok"');
    for (const id of ["extract-on", "extract-fields", "extract-provider", "table-body", "doc-fields", "view-table"]) expect(html).toContain(`id="${id}"`);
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

describe("field extraction", () => {
  let fakeAi: TestServer | null = null;
  afterEach(async () => {
    await fakeAi?.close();
    fakeAi = null;
  });

  const startFakeAi = async () => {
    const asked: string[] = [];
    fakeAi = await startServer({
      "/models": (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "models/gemini-9-flash" }, { id: "models/gemini-9-flash-lite" }] }));
      },
      "/chat/completions": (req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          asked.push(body);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: '{"is_listing": true, "fields": {"closing_date": "2027-02-15"}}' } }] }));
        });
      },
    });
    return asked;
  };

  it("reports which providers have a key, without ever sending the key", async () => {
    const { server, token } = await start({ env: { SCRABY_GEMINI_API_KEY: "secret-key-xyz", GROQ_API_KEY: "shared-key" } });
    const res = await fetch(`${server.url}api/ai`, { headers: { "x-scraby-token": token } });
    const text = await res.text();
    expect(text).not.toContain("secret-key-xyz");
    expect(text).not.toContain("shared-key");
    const { providers } = JSON.parse(text) as { providers: { id: string; configured: boolean; keyEnv: string | null }[] };
    expect(providers.find((p) => p.id === "gemini")).toMatchObject({ configured: true, keyEnv: "SCRABY_GEMINI_API_KEY" });
    // A key under the vendor's own name is not used
    expect(providers.find((p) => p.id === "groq")).toMatchObject({ configured: false, keyEnv: "SCRABY_GROQ_API_KEY" });
    expect((await fetch(`${server.url}api/ai`)).status).toBe(403);
  });

  it("fills fields from embedded data, asks the AI only for the rest, and skips list pages", async () => {
    const asked = await startFakeAi();
    const { server, token } = await start({
      env: { SCRABY_GEMINI_API_KEY: "k" },
      aiBaseUrls: { gemini: (fakeAi as TestServer).url },
      aiClientOverrides: { rpm: 600_000 },
    });
    const list = await events(
      await post(server.url, token, {
        url: `${site.url}/jobs/`,
        depth: 1,
        extract: { fields: "Title\nDate posted\nClosing date\nLink", provider: "gemini" },
      }),
    );

    expect(list.find((e) => e.type === "extract")).toMatchObject({ provider: "Google Gemini", model: "models/gemini-9-flash-lite" });
    const results = list.filter((e) => e.type === "fields").map((e) => (e as unknown as { result: Record<string, unknown> }).result);
    const listPage = results.find((r) => String(r.url).endsWith("/jobs/"));
    const post1 = results.find((r) => String(r.url).endsWith("/jobs/fellowship"));
    expect(listPage?.skipped).toMatch(/Not a single listing/);
    expect(post1).toMatchObject({
      values: { title: "Media Fellowship 2027", date_posted: "2026-12-10", closing_date: "2027-02-15", link: `${site.url}/jobs/fellowship` },
      sources: { title: "structured", date_posted: "structured", closing_date: "ai", link: "page" },
    });
    // One AI call, for the fellowship page only, asking only for the missing field
    expect(asked.length).toBe(1);
    expect(asked[0]).toContain("closing_date");
    expect(asked[0]).not.toContain('\\"title\\": string');
    expect(list.at(-1)?.type).toBe("done");
  });

  it("leaves out old posts by date, without following their links", async () => {
    const { server, token } = await start();
    const list = await events(
      await post(server.url, token, { url: `${site.url}/jobs/old-post`, depth: 1, extract: { fields: "Title", provider: null, dates: { postedFrom: "2026-01-01" } } }),
    );
    // The filter needs a posted date, so that field is added
    const setup = list.find((e) => e.type === "extract") as unknown as { fields: { key: string }[] };
    expect(setup.fields.map((f) => f.key)).toEqual(["title", "date_posted"]);
    const result = list.find((e) => e.type === "fields") as unknown as { result: { skipped: string; outOfDateRange: boolean } };
    expect(result.result).toMatchObject({ skipped: "Posted 2013-04-02, before 2026-01-01", outOfDateRange: true });
    expect(list.filter((e) => e.type === "page").length).toBe(1);
    expect(site.hits).not.toContain("/jobs/older");
  });

  it("refuses dates that are not real dates or ranges that end before they start", async () => {
    const { server, token } = await start();
    const bad = async (dates: unknown) => (await post(server.url, token, { url: `${site.url}/`, extract: { fields: "Title", provider: null, dates } })).status;
    expect(await bad({ postedFrom: "last week" })).toBe(400);
    expect(await bad({ closingFrom: "2027-02-01", closingTo: "2027-01-01" })).toBe(400);
    expect(await bad({ openOnly: true, postedFrom: "2026-01-01" })).toBe(200);
  });

  it("works with no AI at all", async () => {
    const { server, token } = await start();
    const list = await events(await post(server.url, token, { url: `${site.url}/jobs/fellowship`, depth: 0, extract: { fields: "Title, Closing date", provider: null } }));
    const result = list.find((e) => e.type === "fields") as unknown as { result: { values: Record<string, unknown> } };
    expect(result.result.values).toEqual({ title: "Media Fellowship 2027", closing_date: null });
  });

  it("refuses AI extraction without a SCRABY_ key and says which variable to set", async () => {
    const { server, token } = await start({ env: { GEMINI_API_KEY: "shared" } });
    const res = await post(server.url, token, { url: `${site.url}/`, extract: { fields: "Title", provider: "gemini" } });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toMatchObject({ error: expect.stringContaining("SCRABY_GEMINI_API_KEY") });
    expect((await post(server.url, token, { url: `${site.url}/`, extract: { fields: "  ", provider: null } })).status).toBe(400);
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
