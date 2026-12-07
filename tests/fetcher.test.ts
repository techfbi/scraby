import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFetcher, FetchError, parseRetryAfter, redactProxy } from "../src/fetcher.js";
import { html, startConnectProxy, startServer, type TestServer } from "./helpers/server.js";

const noSleep = async (): Promise<void> => {};

let server: TestServer;
let flaky = 0;

beforeAll(async () => {
  server = await startServer({
    "/ok": html("<h1>hello</h1>"),
    "/latin1": (_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=iso-8859-1" });
      res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9])); // "café" in Latin 1
    },
    "/json": (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    },
    "/big": (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("x".repeat(2_000));
    },
    "/bomb": (_req, res) => {
      // 50 KB compressed, 50 MB when expanded
      const bomb = zlib.gzipSync(Buffer.alloc(50 * 1024 * 1024, 0));
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.end(bomb);
    },
    "/gzip": (_req, res) => {
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.end(zlib.gzipSync("<p>zipped</p>"));
    },
    "/slow": (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.write("<p>");
      // never finishes
    },
    "/r1": (_req, res) => {
      res.writeHead(302, { location: "/r2" });
      res.end();
    },
    "/r2": (_req, res) => {
      res.writeHead(301, { location: "/ok" });
      res.end();
    },
    "/loop": (_req, res) => {
      res.writeHead(302, { location: "/loop" });
      res.end();
    },
    "/to-metadata": (_req, res) => {
      res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
    },
    "/to-file": (_req, res) => {
      res.writeHead(302, { location: "file:///etc/passwd" });
      res.end();
    },
    "/flaky": (_req, res) => {
      flaky++;
      if (flaky < 3) {
        res.writeHead(503, { "content-type": "text/plain" });
        return res.end("busy");
      }
      html("<p>finally</p>")(_req, res);
    },
    "/limited": (_req, res) => {
      res.writeHead(429, { "retry-after": "3600" });
      res.end();
    },
    "/missing": html("nope", 404),
    "/echo-ua": (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(String(req.headers["user-agent"]));
    },
  });
});

afterAll(async () => {
  await server.close();
});

const make = (over = {}) =>
  createFetcher({ userAgent: "scraby-test", allowPrivateNetwork: true, sleep: noSleep, timeoutMs: 1500, ...over });

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (err) {
    return err instanceof FetchError ? err.code : `other: ${(err as Error).message}`;
  }
};

describe("fetcher", () => {
  it("fetches HTML and sends the configured user agent", async () => {
    const f = make({ headers: { "user-agent": "spoofed" } });
    const res = await f.fetch(`${server.url}/ok`);
    expect(res.status).toBe(200);
    expect(res.body).toBe("<h1>hello</h1>");
    expect((await f.fetch(`${server.url}/echo-ua`)).body).toBe("scraby-test");
    await f.close();
  });

  it("decodes declared charsets and gzip", async () => {
    const f = make();
    expect((await f.fetch(`${server.url}/latin1`)).body).toBe("café");
    expect((await f.fetch(`${server.url}/gzip`)).body).toBe("<p>zipped</p>");
    await f.close();
  });

  it("refuses localhost unless private networks are allowed", async () => {
    const f = make({ allowPrivateNetwork: false });
    expect(await codeOf(f.fetch(`${server.url}/ok`))).toBe("BLOCKED_ADDRESS");
    await f.close();
  });

  it("checks DNS answers at connect time (rebinding style names)", async () => {
    const resolver = (_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) =>
      cb(null, [{ address: "127.0.0.1", family: 4 }]);
    const blocked = make({ allowPrivateNetwork: false, resolver });
    expect(await codeOf(blocked.fetch(`http://innocent.test:${server.port}/ok`))).toBe("BLOCKED_ADDRESS");
    await blocked.close();

    // Same resolver with private networks allowed proves the lookup is really used to connect
    const allowed = make({ resolver });
    expect((await allowed.fetch(`http://innocent.test:${server.port}/ok`)).body).toBe("<h1>hello</h1>");
    await allowed.close();
  });

  it("enforces the size cap, including on compressed bombs", async () => {
    const f = make({ maxBytes: 1000 });
    expect(await codeOf(f.fetch(`${server.url}/big`))).toBe("TOO_LARGE");
    expect(await codeOf(f.fetch(`${server.url}/bomb`))).toBe("TOO_LARGE");
    await f.close();
  });

  it("times out on responses that never finish", async () => {
    const f = make({ timeoutMs: 300, retries: 0 });
    expect(await codeOf(f.fetch(`${server.url}/slow`))).toBe("TIMEOUT");
    await f.close();
  });

  it("follows redirects and records them", async () => {
    const f = make();
    const res = await f.fetch(`${server.url}/r1`);
    expect(res.finalUrl).toBe(`${server.url}/ok`);
    expect(res.redirects).toEqual([`${server.url}/r2`, `${server.url}/ok`]);
    await f.close();
  });

  it("stops redirect loops and blocked redirect targets", async () => {
    const f = make({ maxRedirects: 3 });
    expect(await codeOf(f.fetch(`${server.url}/loop`))).toBe("TOO_MANY_REDIRECTS");
    expect(await codeOf(f.fetch(`${server.url}/to-file`))).toBe("REDIRECT_BLOCKED");
    expect(await codeOf(f.fetch(`${server.url}/r1`, { allowRedirect: () => false }))).toBe("REDIRECT_BLOCKED");
    await f.close();
  });

  it("blocks redirects into cloud metadata, checking each hop through a proxy", async () => {
    const proxy = await startConnectProxy(server.port);
    // site.test looks public to the guard; the proxy tunnels it to the test server
    const resolver = (h: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) =>
      h === "site.test" ? cb(null, [{ address: "93.184.216.34", family: 4 }]) : cb(new Error("unknown host"), []);
    const f = make({ allowPrivateNetwork: false, resolver });

    const ok = await f.fetch("http://site.test/ok", { proxyUrl: proxy.url });
    expect(ok.body).toBe("<h1>hello</h1>");
    expect(proxy.connects).toContain("site.test:80");

    expect(await codeOf(f.fetch("http://site.test/to-metadata", { proxyUrl: proxy.url }))).toBe("BLOCKED_ADDRESS");
    expect(proxy.connects.some((c) => c.startsWith("169.254"))).toBe(false);
    await f.close();
    await proxy.close();
  });

  it("reports proxy auth failures as proxy problems", async () => {
    const proxy = await startConnectProxy(server.port, "bob:secret");
    const f = make();
    const err = await f.fetch(`${server.url}/ok`, { proxyUrl: proxy.url }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FetchError);
    expect((err as FetchError).details.proxyFailed).toBe(true);
    const good = await f.fetch(`${server.url}/ok`, { proxyUrl: proxy.url.replace("http://", "http://bob:secret@") });
    expect(good.body).toBe("<h1>hello</h1>");
    await f.close();
    await proxy.close();
  });

  it("skips content types it was not asked for", async () => {
    const f = make();
    expect(await codeOf(f.fetch(`${server.url}/json`))).toBe("UNSUPPORTED_TYPE");
    expect((await f.fetch(`${server.url}/json`, { accept: ["application/json"] })).body).toBe("{}");
    await f.close();
  });

  it("retries 5xx and gives up on long Retry-After", async () => {
    const f = make({ retries: 3 });
    expect((await f.fetch(`${server.url}/flaky`)).body).toBe("<p>finally</p>");
    expect(await codeOf(f.fetch(`${server.url}/limited`))).toBe("RATE_LIMITED");
    expect(await codeOf(f.fetch(`${server.url}/missing`))).toBe("HTTP_STATUS");
    await f.close();
  });
});

describe("options", () => {
  it("ignores options passed as undefined instead of losing the defaults", async () => {
    const f = createFetcher({ userAgent: "scraby-test", allowPrivateNetwork: true, timeoutMs: undefined, maxBytes: undefined, retries: undefined });
    expect((await f.fetch(`${server.url}/ok`)).body).toBe("<h1>hello</h1>");
    await f.close();
  });
});

describe("helpers", () => {
  it("redacts proxy credentials", () => {
    expect(redactProxy("http://bob:secret@proxy.example:8080")).toBe("http://****:****@proxy.example:8080");
    expect(redactProxy("http://proxy.example:8080")).toBe("http://proxy.example:8080");
    expect(redactProxy("::nonsense")).toBe("[invalid proxy]");
  });

  it("parses Retry-After in both forms", () => {
    expect(parseRetryAfter("5")).toBe(5000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 0)).toBe(10_000);
    expect(parseRetryAfter("soon")).toBeNull();
    expect(parseRetryAfter(undefined)).toBeNull();
  });
});
