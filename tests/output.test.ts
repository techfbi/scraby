import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CrawledPage } from "../src/crawler.js";
import { createWriter, OutputPathError, safeJoin } from "../src/output.js";

const page = (url: string, over: Partial<CrawledPage> = {}): CrawledPage => ({
  url,
  finalUrl: url,
  depth: 0,
  status: 200,
  title: "Title",
  description: "",
  lang: "en",
  canonical: null,
  markdown: "# Hello\n\nWorld",
  wordCount: 2,
  links: [],
  chunks: [{ index: 0, headings: ["Hello"], text: "World", chars: 5 }],
  structured: [],
  rendered: false,
  fetchedAt: "2026-12-07T00:00:00.000Z",
  ...over,
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "scraby-out-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const listAll = async (root: string): Promise<string[]> => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join("/"))
    .sort();
};

describe("safeJoin", () => {
  it("refuses paths that escape the root", () => {
    expect(() => safeJoin(dir, "../evil.md")).toThrow(OutputPathError);
    expect(() => safeJoin(dir, "a/../../evil.md")).toThrow(OutputPathError);
    expect(() => safeJoin(dir, path.resolve("/etc/passwd"))).toThrow(OutputPathError);
    expect(safeJoin(dir, "a/b.md")).toBe(path.join(dir, "a", "b.md"));
  });
});

describe("markdown writer", () => {
  it("writes one file per page with safe front matter and a manifest", async () => {
    const w = await createWriter(dir, "md");
    await w.write(page("https://example.com/docs/intro", { title: 'Evil\n---\ninjected: true "quote"' }));
    await w.write(page("https://example.com/"));
    const result = await w.close();
    expect(result.files).toBe(3);

    expect(await listAll(dir)).toEqual(["example.com/docs/intro.md", "example.com/index.md", "manifest.json"]);
    const md = await readFile(path.join(dir, "example.com/docs/intro.md"), "utf8");
    // The title stays on one line, so it cannot close the front matter early
    expect(md).toContain('title: "Evil\\n---\\ninjected: true \\"quote\\""');
    expect(md.match(/^---$/gm)).toHaveLength(2);
    expect(md).toContain("# Hello");

    const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8"));
    expect(manifest.pages).toHaveLength(2);
  });

  it("keeps hostile URLs inside the output folder", async () => {
    const w = await createWriter(dir, "md");
    for (const u of [
      "https://example.com/%2e%2e/%2e%2e/%2e%2e/escape",
      "https://example.com/..%2f..%2f..%2fescape2",
      "https://example.com/a%5c..%5c..%5cwin",
      "https://example.com/.ssh/authorized_keys",
      "https://example.com/aux",
    ]) {
      await w.write(page(u));
    }
    await w.close();
    const files = await listAll(dir);
    expect(files.every((f) => f.startsWith("example.com/") || f === "manifest.json")).toBe(true);
    expect(files.some((f) => f.includes(".ssh"))).toBe(false);
    const parent = await readdir(path.dirname(dir));
    expect(parent).not.toContain("escape.md");
  });

  it("does not overwrite pages whose names collide", async () => {
    const w = await createWriter(dir, "md");
    await w.write(page("https://example.com/a.html", { markdown: "first" }));
    await w.write(page("https://example.com/a", { markdown: "second" }));
    await w.close();
    const files = (await listAll(dir)).filter((f) => f.endsWith(".md"));
    expect(files).toHaveLength(2);
  });
});

describe("json and jsonl writers", () => {
  it("writes json per page", async () => {
    const w = await createWriter(dir, "json");
    await w.write(page("https://example.com/x"));
    await w.close();
    const data = JSON.parse(await readFile(path.join(dir, "example.com/x.json"), "utf8"));
    expect(data.title).toBe("Title");
    expect(data.chunks).toHaveLength(1);
  });

  it("writes pages.jsonl and chunks.jsonl ready for embedding", async () => {
    const w = await createWriter(dir, "jsonl");
    await w.write(page("https://example.com/1"));
    await w.write(page("https://example.com/2", { title: "line\nbreak" }));
    await w.close();
    const pages = (await readFile(path.join(dir, "pages.jsonl"), "utf8")).trim().split("\n");
    const chunks = (await readFile(path.join(dir, "chunks.jsonl"), "utf8")).trim().split("\n");
    expect(pages).toHaveLength(2);
    expect(chunks).toHaveLength(2);
    expect(JSON.parse(chunks[1] as string)).toMatchObject({ url: "https://example.com/2", title: "line\nbreak", text: "World" });
    expect(JSON.parse(pages[0] as string).chunks).toBeUndefined();
  });

  it("rejects unknown formats and drive roots", async () => {
    await expect(createWriter(dir, "xml" as never)).rejects.toBeInstanceOf(OutputPathError);
    await expect(createWriter(path.parse(dir).root, "md")).rejects.toBeInstanceOf(OutputPathError);
  });
});
