import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFetcher } from "../src/fetcher.js";
import { createProxyPool, NoHealthyProxyError, parseProxyList } from "../src/proxies.js";
import { html, startConnectProxy, startServer, type TestProxy, type TestServer } from "./helpers/server.js";

describe("parseProxyList", () => {
  it("reads the common formats and skips comments and duplicates", () => {
    const { proxies, errors } = parseProxyList(
      [
        "# my proxies",
        "",
        "http://1.2.3.4:8080",
        "5.6.7.8:3128",
        "9.9.9.9:8000:bob:p@ss",
        "https://user:pw@proxy.example:443",
        "http://1.2.3.4:8080",
      ].join("\r\n"),
    );
    expect(errors).toEqual([]);
    expect(proxies).toEqual([
      "http://1.2.3.4:8080",
      "http://5.6.7.8:3128",
      "http://bob:p%40ss@9.9.9.9:8000",
      "https://user:pw@proxy.example:443",
    ]);
  });

  it("reports bad lines without echoing secrets", () => {
    const { proxies, errors } = parseProxyList(
      ["socks5://u:topsecret@1.2.3.4:1080", "just-a-host", "http://:8080", "http://u:topsecret@1.2.3.4:80/path"].join("\n"),
    );
    expect(proxies).toEqual([]);
    expect(errors).toHaveLength(4);
    expect(errors.join(" ")).not.toContain("topsecret");
    expect(errors[0]).toMatch(/line 1: unsupported proxy type "socks5"/);
  });
});

describe("proxy pool", () => {
  it("rotates through live proxies", () => {
    const pool = createProxyPool(["http://a:1", "http://b:1", "http://c:1"]);
    expect([pool.next(), pool.next(), pool.next(), pool.next()]).toEqual(["http://a:1", "http://b:1", "http://c:1", "http://a:1"]);
  });

  it("drops a proxy after repeated failures and a success resets the count", () => {
    const pool = createProxyPool(["http://a:1", "http://b:1"], { maxFailures: 2 });
    pool.reportFailure("http://a:1");
    pool.reportSuccess("http://a:1");
    pool.reportFailure("http://a:1");
    expect(pool.status()[0]?.alive).toBe(true);
    pool.reportFailure("http://a:1");
    expect(pool.status()[0]?.alive).toBe(false);
    expect([pool.next(), pool.next()]).toEqual(["http://b:1", "http://b:1"]);
  });

  it("never falls back to a direct connection when all proxies are dead", () => {
    const pool = createProxyPool(["http://a:1"], { maxFailures: 1 });
    pool.reportFailure("http://a:1");
    expect(() => pool.next()).toThrow(NoHealthyProxyError);
  });

  it("returns undefined when no proxies are configured", () => {
    expect(createProxyPool([]).next()).toBeUndefined();
  });

  it("hides credentials in status", () => {
    const pool = createProxyPool(["http://bob:secret@a:1"]);
    expect(JSON.stringify(pool.status())).not.toContain("secret");
  });
});

describe("health check", () => {
  let site: TestServer;
  let proxy: TestProxy;
  beforeAll(async () => {
    site = await startServer({ "/": html("<p>up</p>") });
    proxy = await startConnectProxy(site.port);
  });
  afterAll(async () => {
    await proxy.close();
    await site.close();
  });

  it("keeps working proxies and removes dead ones", async () => {
    const fetcher = createFetcher({ userAgent: "scraby/test", allowPrivateNetwork: true, timeoutMs: 1000 });
    const pool = createProxyPool([proxy.url, "http://127.0.0.1:9"]);
    const result = await pool.checkHealth(fetcher, `${site.url}/`);
    expect(result.map((r) => r.alive)).toEqual([true, false]);
    expect(pool.next()).toBe(proxy.url);
    expect(pool.next()).toBe(proxy.url);
    await fetcher.close();
  });
});
