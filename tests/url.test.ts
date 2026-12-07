import { describe, expect, it } from "vitest";
import { globToRegExp, isInScope, normalizeUrl, urlToRelativePath, type ScopeRules } from "../src/url.js";

describe("normalizeUrl", () => {
  it("drops fragments, credentials, default ports and tracking params", () => {
    expect(normalizeUrl("HTTPS://user:pass@Example.COM:443/a?utm_source=x&b=2&a=1#top")).toBe(
      "https://example.com/a?a=1&b=2",
    );
  });

  it("resolves relative links against a base", () => {
    expect(normalizeUrl("../b", "https://example.com/docs/a/")).toBe("https://example.com/docs/b");
  });

  it("rejects non web schemes", () => {
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", "mailto:a@b.c", "ftp://x"]) {
      expect(normalizeUrl(bad)).toBeNull();
    }
  });

  it("rejects junk and overly long input", () => {
    expect(normalizeUrl("")).toBeNull();
    expect(normalizeUrl("not a url")).toBeNull();
    expect(normalizeUrl(`https://example.com/${"a".repeat(3000)}`)).toBeNull();
  });
});

describe("globToRegExp", () => {
  it("matches single and double stars", () => {
    expect(globToRegExp("/docs/*").test("/docs/intro")).toBe(true);
    expect(globToRegExp("/docs/*").test("/docs/a/b")).toBe(false);
    expect(globToRegExp("/docs/**").test("/docs/a/b")).toBe(true);
  });

  it("treats regex characters literally", () => {
    const re = globToRegExp("/a.b(c)+");
    expect(re.test("/a.b(c)+")).toBe(true);
    expect(re.test("/aXb(c)")).toBe(false);
  });

  it("stays fast on long runs of stars", () => {
    const re = globToRegExp(`/${"*".repeat(500)}x`);
    const start = Date.now();
    re.test(`/${"a".repeat(5000)}`);
    expect(Date.now() - start).toBeLessThan(200);
  });
});

describe("isInScope", () => {
  const rules = (over: Partial<ScopeRules> = {}): ScopeRules => ({
    hosts: new Set(["example.com"]),
    allowSubdomains: false,
    include: [],
    exclude: [],
    ...over,
  });

  it("keeps the crawl on the listed hosts", () => {
    expect(isInScope("https://example.com/a", rules())).toBe(true);
    expect(isInScope("https://evil.com/a", rules())).toBe(false);
    expect(isInScope("https://docs.example.com/a", rules())).toBe(false);
    expect(isInScope("https://docs.example.com/a", rules({ allowSubdomains: true }))).toBe(true);
  });

  it("does not treat lookalike hosts as subdomains", () => {
    expect(isInScope("https://badexample.com/a", rules({ allowSubdomains: true }))).toBe(false);
    expect(isInScope("https://example.com.evil.com/a", rules({ allowSubdomains: true }))).toBe(false);
  });

  it("applies include and exclude patterns", () => {
    const r = rules({ include: [globToRegExp("/docs/**")], exclude: [globToRegExp("/docs/old/**")] });
    expect(isInScope("https://example.com/docs/new", r)).toBe(true);
    expect(isInScope("https://example.com/docs/old/x", r)).toBe(false);
    expect(isInScope("https://example.com/blog", r)).toBe(false);
  });
});

describe("urlToRelativePath", () => {
  it("maps pages to readable paths", () => {
    expect(urlToRelativePath("https://example.com/", "md")).toBe("example.com/index.md");
    expect(urlToRelativePath("https://example.com/docs/intro.html", "md")).toBe("example.com/docs/intro.md");
    expect(urlToRelativePath("https://example.com:8080/a/", "md")).toBe("example.com_8080/a/index.md");
  });

  it("never produces traversal or reserved names", () => {
    const paths = [
      urlToRelativePath("https://example.com/%2e%2e/%2e%2e/etc/passwd", "md"),
      urlToRelativePath("https://example.com/..%2f..%2fsecret", "md"),
      urlToRelativePath("https://example.com/a%5c..%5c..%5cwin", "md"),
      urlToRelativePath("https://example.com/con", "md"),
      urlToRelativePath("https://example.com/.git/config", "md"),
    ];
    for (const p of paths) {
      for (const seg of p.split("/")) {
        expect(seg).not.toBe("..");
        expect(seg.startsWith(".")).toBe(false);
        expect(seg).not.toMatch(/[\\:]/);
      }
    }
    expect(paths[3]).toBe("example.com/_con.md");
  });

  it("keeps pages with different queries apart and limits length", () => {
    const a = urlToRelativePath("https://example.com/list?page=1", "md");
    const b = urlToRelativePath("https://example.com/list?page=2", "md");
    expect(a).not.toBe(b);
    const long = urlToRelativePath(`https://example.com/${"x".repeat(500)}`, "md");
    expect(long.split("/").every((s) => s.length <= 90)).toBe(true);
  });
});
