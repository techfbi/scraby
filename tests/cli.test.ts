import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EXIT, runCli } from "../src/cli-core.js";
import { html, startConnectProxy, startServer, type TestProxy, type TestServer } from "./helpers/server.js";

let site: TestServer;
let proxy: TestProxy;
let dir: string;

beforeAll(async () => {
  const page = (t: string, links: string[]) =>
    html(`<html><head><title>${t}</title></head><body><main><h1>${t}</h1><p>${"Words for the page. ".repeat(12)}</p>${links.map((l) => `<a href="${l}">x</a>`).join("")}</main></body></html>`);
  site = await startServer({ "/": page("Home", ["/a", "/b"]), "/a": page("A", []), "/b": page("B", []) });
  proxy = await startConnectProxy(site.port, "bob:hunter2");
});
afterAll(async () => {
  await proxy.close();
  await site.close();
});
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "scraby-cli-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const cli = async (args: string[], env: NodeJS.ProcessEnv = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, { out: (l) => out.push(l), err: (l) => err.push(l), env });
  return { code, out: out.join("\n"), err: err.join("\n") };
};

describe("cli", () => {
  it("crawls and writes Markdown", async () => {
    const r = await cli([`${site.url}/`, "--allow-private-network", "--delay", "0", "-o", dir]);
    expect(r.code).toBe(EXIT.ok);
    expect(r.out).toMatch(/Saved 3 pages/);
    const files = await readdir(path.join(dir, "127.0.0.1_" + site.port));
    expect(files.sort()).toEqual(["a.md", "b.md", "index.md"]);
  });

  it("writes JSONL chunks", async () => {
    const r = await cli([`${site.url}/`, "--allow-private-network", "--delay", "0", "-o", dir, "-f", "jsonl", "--chunk-size", "300"]);
    expect(r.code).toBe(EXIT.ok);
    const chunks = (await readFile(path.join(dir, "chunks.jsonl"), "utf8")).trim().split("\n");
    expect(chunks.length).toBeGreaterThanOrEqual(3);
  });

  it("explains how to crawl your own local site", async () => {
    const r = await cli([`${site.url}/`, "--delay", "0", "-o", dir]);
    expect(r.code).toBe(EXIT.usage);
    expect(r.err).toMatch(/--allow-private-network/);
  });

  it("explains when nothing could be saved", async () => {
    const r = await cli([`${site.url}/`, "--allow-private-network", "--delay", "0", "-o", dir, "--include", "/nothing"]);
    expect(r.code).toBe(EXIT.ok);
    expect(r.out).toMatch(/Saved 1 page/);
    const none = await cli([`${site.url}/missing`, "--allow-private-network", "--delay", "0", "-o", dir]);
    expect(none.out).toMatch(/Saved 0 pages.*1 fetch/);
    expect(none.err).toMatch(/--verbose/);
    const verbose = await cli([`${site.url}/missing`, "--allow-private-network", "--delay", "0", "-o", dir, "-v"]);
    expect(verbose.err).toMatch(/HTTP 404/);
  });

  it("rejects bad arguments with the usage exit code", async () => {
    for (const args of [
      [],
      ["file:///etc/passwd", "-o", dir],
      [`${site.url}/`, "--depth", "-1"],
      [`${site.url}/`, "--depth", "two"],
      [`${site.url}/`, "--concurrency", "1000"],
      [`${site.url}/`, "--format", "xml"],
      [`${site.url}/`, "--render", "maybe"],
    ]) {
      expect((await cli(args)).code, args.join(" ")).toBe(EXIT.usage);
    }
  });

  it("reads proxies from a file and never prints their passwords", async () => {
    const file = path.join(dir, "proxies.txt");
    await writeFile(file, `# test proxy\n${proxy.url.replace("http://", "http://bob:hunter2@")}\n`);
    const r = await cli([`${site.url}/`, "--allow-private-network", "--delay", "0", "-o", path.join(dir, "out"), "--proxies", file, "-v"]);
    expect(r.code).toBe(EXIT.ok);
    expect(r.out).toMatch(/Saved 3 pages/);
    expect(r.out + r.err).not.toContain("hunter2");
    expect(proxy.connects.length).toBeGreaterThan(0);
  });

  it("reads proxies from SCRABY_PROXIES and reports bad entries without secrets", async () => {
    const r = await cli([`${site.url}/`, "-o", dir], { SCRABY_PROXIES: "socks5://u:hunter2@1.2.3.4:1080" });
    expect(r.code).toBe(EXIT.usage);
    expect(r.err).toMatch(/unsupported proxy type/);
    expect(r.err).not.toContain("hunter2");
  });

  it("fails cleanly when every proxy is dead", async () => {
    const r = await cli([`${site.url}/`, "--allow-private-network", "-o", dir], { SCRABY_PROXIES: "http://127.0.0.1:9" });
    expect(r.code).toBe(EXIT.failed);
    expect(r.err).toMatch(/expose your own IP/);
  });

  it("prints help and version", async () => {
    expect((await cli(["--help"])).code).toBe(EXIT.ok);
    const v = await cli(["--version"]);
    expect(v.code).toBe(EXIT.ok);
    expect(v.out).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
