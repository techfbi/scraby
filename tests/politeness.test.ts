import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFetcher } from "../src/fetcher.js";
import { createHostScheduler, createRobots } from "../src/politeness.js";
import { startServer, type TestServer } from "./helpers/server.js";

const text =
  (body: string, status = 200, type = "text/plain") =>
  (_req: unknown, res: import("node:http").ServerResponse) => {
    res.writeHead(status, { "content-type": type });
    res.end(body);
  };

const servers: TestServer[] = [];
const serve = async (robots: Parameters<typeof startServer>[0][string]) => {
  const s = await startServer({ "/robots.txt": robots });
  servers.push(s);
  return s;
};

afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

const fetcher = createFetcher({ userAgent: "scraby/test", allowPrivateNetwork: true, retries: 0, timeoutMs: 1000 });
afterAll(() => fetcher.close());

describe("robots.txt", () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await serve(
      text(
        [
          "User-agent: *",
          "Disallow: /private/",
          "",
          "User-agent: scraby",
          "Disallow: /no-bots",
          "Allow: /no-bots/ok",
          "Crawl-delay: 2",
          "",
          "Sitemap: https://example.com/sitemap.xml",
        ].join("\n"),
      ),
    );
  });

  it("follows the group for our agent token", async () => {
    const robots = createRobots({ fetcher, agentToken: "scraby" });
    expect(await robots.isAllowed(`${site.url}/docs`)).toBe(true);
    expect(await robots.isAllowed(`${site.url}/no-bots/x`)).toBe(false);
    expect(await robots.isAllowed(`${site.url}/no-bots/ok`)).toBe(true);
    // Our specific group replaces the * group, as the standard says
    expect(await robots.isAllowed(`${site.url}/private/x`)).toBe(true);
    const rules = await robots.rulesFor(`${site.url}/`);
    expect(rules.crawlDelayMs).toBe(2000);
    expect(rules.sitemaps).toEqual(["https://example.com/sitemap.xml"]);
  });

  it("uses the * group for other agents", async () => {
    const robots = createRobots({ fetcher, agentToken: "otherbot" });
    expect(await robots.isAllowed(`${site.url}/private/x`)).toBe(false);
    expect(await robots.isAllowed(`${site.url}/no-bots`)).toBe(true);
  });

  it("fetches robots.txt once per site", async () => {
    const robots = createRobots({ fetcher, agentToken: "scraby" });
    const before = site.hits.length;
    await Promise.all([robots.isAllowed(`${site.url}/a`), robots.isAllowed(`${site.url}/b`), robots.isAllowed(`${site.url}/c`)]);
    expect(site.hits.length - before).toBe(1);
  });

  it("caps huge crawl delays", async () => {
    const slow = await serve(text("User-agent: *\nCrawl-delay: 86400"));
    const robots = createRobots({ fetcher, agentToken: "scraby", maxCrawlDelayMs: 10_000 });
    expect((await robots.rulesFor(`${slow.url}/`)).crawlDelayMs).toBe(10_000);
  });

  it("allows everything when robots.txt is missing", async () => {
    const missing = await serve(text("gone", 404));
    const robots = createRobots({ fetcher, agentToken: "scraby" });
    expect(await robots.isAllowed(`${missing.url}/anything`)).toBe(true);
  });

  it("blocks everything when robots.txt errors or is rate limited", async () => {
    for (const status of [500, 503, 429]) {
      const broken = await serve(text("oops", status));
      const robots = createRobots({ fetcher, agentToken: "scraby" });
      expect(await robots.isAllowed(`${broken.url}/anything`), String(status)).toBe(false);
      expect((await robots.rulesFor(`${broken.url}/`)).blockedReason).toContain(String(status));
    }
  });

  it("blocks everything when robots.txt cannot be reached", async () => {
    const robots = createRobots({ fetcher, agentToken: "scraby" });
    // Port 9 (discard) is closed on test machines
    expect(await robots.isAllowed("http://127.0.0.1:9/page")).toBe(false);
  });
});

describe("host scheduler", () => {
  it("spaces requests to one host and leaves other hosts alone", async () => {
    let clock = 0;
    const waits: number[] = [];
    const scheduler = createHostScheduler(
      () => clock,
      async (ms) => {
        waits.push(ms);
      },
    );
    await Promise.all([scheduler.wait("a", 1000), scheduler.wait("a", 1000), scheduler.wait("a", 1000)]);
    expect(waits).toEqual([1000, 2000]);
    await scheduler.wait("b", 1000);
    expect(waits).toEqual([1000, 2000]);
    clock = 5000;
    await scheduler.wait("a", 1000);
    expect(waits).toEqual([1000, 2000]);
  });
});
