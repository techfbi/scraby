import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentTokenOf, crawl, CrawlConfigError, withWwwTwin, type CrawledPage, type CrawlIssue, type CrawlOptions } from "../src/crawler.js";
import { NoHealthyProxyError } from "../src/proxies.js";
import { VERSION } from "../src/version.js";
import { html, startConnectProxy, startServer, type TestProxy, type TestServer } from "./helpers/server.js";

const body = (title: string, links: string[], extra = "") =>
  `<html><head><title>${title}</title>${extra}</head><body><main><h1>${title}</h1><p>${"Plenty of real words here. ".repeat(10)}</p>${links
    .map((l) => `<a href="${l}">${l}</a>`)
    .join(" ")}</main></body></html>`;

let site: TestServer;
let proxy: TestProxy;

beforeAll(async () => {
  site = await startServer({
    "/robots.txt": (_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("User-agent: *\nDisallow: /secret\n");
    },
    "/": html(body("Home", ["/a", "/b", "/secret", "/noindex", "/nofollow", "/old", "https://elsewhere.example/x", "/file.pdf"])),
    "/a": html(body("A", ["/a/deep", "/b"])),
    "/a/deep": html(body("Deep", ["/a/deeper"])),
    "/a/deeper": html(body("Deeper", [])),
    "/b": html(body("B", ["/"])),
    "/secret": html(body("Secret", [])),
    "/noindex": html(body("Hidden", ["/from-noindex"], `<meta name="robots" content="noindex">`)),
    "/from-noindex": html(body("From noindex", [])),
    "/nofollow": html(body("No follow", ["/never-found"]), 200, { "x-robots-tag": "nofollow" }),
    "/never-found": html(body("Never", [])),
    "/old": (_req, res) => {
      res.writeHead(301, { location: "/b" });
      res.end();
    },
    "/file.pdf": (_req, res) => {
      res.writeHead(200, { "content-type": "application/pdf" });
      res.end("%PDF");
    },
  });
  proxy = await startConnectProxy(site.port);
});

afterAll(async () => {
  await proxy.close();
  await site.close();
});

const run = async (over: Partial<CrawlOptions> = {}) => {
  const pages: CrawledPage[] = [];
  const issues: CrawlIssue[] = [];
  const summary = await crawl({
    startUrls: [`${site.url}/`],
    allowPrivateNetwork: true,
    delayMs: 0,
    onPage: (p) => {
      pages.push(p);
    },
    onIssue: (i) => {
      issues.push(i);
    },
    ...over,
  });
  const paths = pages.map((p) => new URL(p.url).pathname).sort();
  return { pages, issues, summary, paths };
};

describe("crawl", () => {
  it("crawls in scope, follows robots rules, meta robots and depth", async () => {
    const { paths, issues, summary, pages } = await run({ maxDepth: 2 });
    expect(paths).toEqual(["/", "/a", "/a/deep", "/b", "/from-noindex", "/nofollow"]);
    expect(summary.stoppedBecause).toBe("done");

    const reasons = Object.fromEntries(issues.map((i) => [new URL(i.url).pathname, i.reason]));
    expect(reasons["/secret"]).toBe("robots");
    expect(reasons["/noindex"]).toBe("noindex");
    expect(reasons["/old"]).toBe("duplicate");
    expect(reasons["/file.pdf"]).toBe("fetch");
    // Links on a noindex page are still followed, links on a nofollow page are not
    expect(paths).not.toContain("/never-found");
    expect(issues.some((i) => i.url.includes("elsewhere.example"))).toBe(false);
    expect(site.hits).not.toContain("/secret");

    const home = pages.find((p) => p.url === `${site.url}/`);
    expect(home?.title).toBe("Home");
    expect(home?.markdown).toContain("# Home");
    expect(home?.chunks.length).toBeGreaterThan(0);
  });

  it("respects depth for pages found through noindex pages", async () => {
    const { paths } = await run({ maxDepth: 1 });
    expect(paths).not.toContain("/from-noindex");
    expect(paths).not.toContain("/a/deep");
  });

  it("does not queue links from pages the followLinks hook turns down, and survives a throwing hook", async () => {
    const asked: string[] = [];
    const { paths } = await run({
      maxDepth: 2,
      followLinks: (p) => {
        asked.push(new URL(p.finalUrl).pathname);
        return new URL(p.finalUrl).pathname !== "/a";
      },
    });
    expect(asked).toContain("/a");
    expect(paths).toContain("/a");
    expect(paths).not.toContain("/a/deep");

    const throwing = await run({ maxDepth: 2, followLinks: () => { throw new Error("boom"); } });
    expect(throwing.paths).toContain("/a/deep");
  });

  it("stops at maxPages", async () => {
    const { pages, summary } = await run({ maxPages: 2, concurrency: 4 });
    expect(pages).toHaveLength(2);
    expect(summary.stoppedBecause).toBe("maxPages");
  });

  it("fetches only the start URL at depth 0", async () => {
    const { paths } = await run({ maxDepth: 0 });
    expect(paths).toEqual(["/"]);
  });

  it("applies include and exclude globs", async () => {
    const { paths } = await run({ maxDepth: 3, include: ["/", "/a", "/a/**"], exclude: ["/a/deeper"] });
    expect(paths).toEqual(["/", "/a", "/a/deep"]);
  });

  it("can stop early with an abort signal", async () => {
    const controller = new AbortController();
    const { pages, summary } = await run({
      concurrency: 1,
      onPage: () => controller.abort(),
      signal: controller.signal,
    });
    expect(summary.stoppedBecause).toBe("aborted");
    expect(pages).toHaveLength(0); // onPage replaced, nothing collected
  });

  it("refuses private start URLs by default, before any request", async () => {
    const before = site.hits.length;
    await expect(run({ allowPrivateNetwork: false })).rejects.toThrow(/allowPrivateNetwork/);
    expect(site.hits.length).toBe(before);
  });

  it("routes every request through the proxies when given", async () => {
    const before = proxy.connects.length;
    const { paths } = await run({ maxDepth: 1, proxies: [proxy.url] });
    expect(paths).toContain("/a");
    expect(proxy.connects.length - before).toBeGreaterThan(3);
  });

  it("stops instead of going direct when no proxy works", async () => {
    await expect(run({ proxies: ["http://127.0.0.1:9"] })).rejects.toBeInstanceOf(NoHealthyProxyError);
  });

  it("validates options", async () => {
    await expect(run({ startUrls: ["file:///etc/passwd"] })).rejects.toBeInstanceOf(CrawlConfigError);
    await expect(run({ startUrls: [] })).rejects.toBeInstanceOf(CrawlConfigError);
    await expect(run({ maxDepth: -1 })).rejects.toBeInstanceOf(CrawlConfigError);
    await expect(run({ concurrency: 1.5 })).rejects.toBeInstanceOf(CrawlConfigError);
    await expect(run({ userAgent: "bot\r\nX-Evil: 1" })).rejects.toBeInstanceOf(CrawlConfigError);
    await expect(run({ render: "sometimes" as never })).rejects.toBeInstanceOf(CrawlConfigError);
  });
});

describe("misc", () => {
  it("derives the robots token from the user agent", () => {
    expect(agentTokenOf("scraby/0.1.0 (+https://x)")).toBe("scraby");
    expect(agentTokenOf("My Bot")).toBe("My");
    expect(agentTokenOf("///")).toBe("scraby");
  });

  it("treats a host and its www. twin as one site, but nothing else", () => {
    expect(withWwwTwin("opportunitiesforafricans.com")).toEqual(["opportunitiesforafricans.com", "www.opportunitiesforafricans.com"]);
    expect(withWwwTwin("WWW.Example.com")).toEqual(["www.example.com", "example.com"]);
    expect(withWwwTwin("docs.example.com")).toEqual(["docs.example.com", "www.docs.example.com"]);
    expect(withWwwTwin("127.0.0.1")).toEqual(["127.0.0.1"]);
    expect(withWwwTwin("localhost")).toEqual(["localhost"]);
    expect(withWwwTwin("[::1]")).toEqual(["[::1]"]);
  });

  it("keeps VERSION in step with package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});

describe("resilience", () => {
  let hostile: TestServer;
  beforeAll(async () => {
    hostile = await startServer({
      "/": html(`<html><body><main><p>${"Real words. ".repeat(30)}</p><a href="/deep">d</a><a href="/fine">f</a></main></body></html>`),
      "/deep": html(`<main>${"<div>".repeat(200_000)}x</main>`),
      "/fine": html(`<html><body><main><p>${"Fine words. ".repeat(30)}</p></main></body></html>`),
    });
  });
  afterAll(async () => {
    await hostile.close();
  });

  it("skips a hostile page and keeps crawling", async () => {
    const pages: string[] = [];
    const issues: CrawlIssue[] = [];
    const summary = await crawl({
      startUrls: [`${hostile.url}/`],
      allowPrivateNetwork: true,
      delayMs: 0,
      onPage: (p) => {
        pages.push(new URL(p.url).pathname);
      },
      onIssue: (i) => {
        issues.push(i);
      },
    });
    expect(pages.sort()).toEqual(["/", "/fine"]);
    expect(issues.find((i) => i.url.endsWith("/deep"))?.reason).toBe("extract");
    expect(summary.stoppedBecause).toBe("done");
  });

  it("stops the crawl when saving a page fails", async () => {
    await expect(
      crawl({
        startUrls: [`${hostile.url}/`],
        allowPrivateNetwork: true,
        delayMs: 0,
        onPage: () => {
          throw new Error("disk full");
        },
      }),
    ).rejects.toThrow("disk full");
  });

  it("does not let a dead proxy mark a site as blocked by robots.txt", async () => {
    const good = await startConnectProxy(hostile.port);
    const issues: CrawlIssue[] = [];
    const pages: string[] = [];
    try {
      await crawl({
        startUrls: [`${hostile.url}/`],
        allowPrivateNetwork: true,
        delayMs: 0,
        maxDepth: 0,
        // The dead proxy comes first, so robots.txt is tried through it first
        proxies: ["http://127.0.0.1:9", good.url],
        checkProxies: false,
        onPage: (p) => {
          pages.push(p.url);
        },
        onIssue: (i) => {
          issues.push(i);
        },
      });
    } finally {
      await good.close();
    }
    expect(issues.filter((i) => i.reason === "robots")).toEqual([]);
    expect(pages).toEqual([`${hostile.url}/`]);
  });

  it("stops with a clear error when every proxy dies during the crawl", async () => {
    await expect(
      crawl({
        startUrls: [`${hostile.url}/`],
        allowPrivateNetwork: true,
        delayMs: 0,
        proxies: ["http://127.0.0.1:9"],
        checkProxies: false,
      }),
    ).rejects.toBeInstanceOf(NoHealthyProxyError);
  });
});
