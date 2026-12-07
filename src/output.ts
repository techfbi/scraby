import { createHash } from "node:crypto";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CrawledPage } from "./crawler.js";
import { urlToRelativePath } from "./url.js";

export type OutputFormat = "md" | "json" | "jsonl";

export interface Writer {
  write: (page: CrawledPage) => Promise<void>;
  close: () => Promise<{ files: number; outDir: string }>;
}

export class OutputPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutputPathError";
  }
}

/** Resolves a relative path inside root and refuses anything that would land outside it */
export const safeJoin = (root: string, relative: string): string => {
  const base = path.resolve(root);
  const full = path.resolve(base, relative);
  if (full !== base && !full.startsWith(base + path.sep)) {
    throw new OutputPathError(`Refusing to write outside the output folder: ${relative}`);
  }
  return full;
};

// Values go into front matter as JSON strings, which YAML reads as is.
// That escapes newlines and quotes, so a page title cannot break out.
const frontMatter = (page: CrawledPage): string =>
  [
    "---",
    `url: ${JSON.stringify(page.finalUrl)}`,
    `title: ${JSON.stringify(page.title)}`,
    page.description ? `description: ${JSON.stringify(page.description)}` : null,
    page.lang ? `lang: ${JSON.stringify(page.lang)}` : null,
    `fetched_at: ${JSON.stringify(page.fetchedAt)}`,
    `words: ${page.wordCount}`,
    "---",
    "",
  ]
    .filter((l) => l !== null)
    .join("\n");

const endStream = (stream: WriteStream): Promise<void> =>
  new Promise((resolve, reject) => {
    stream.once("error", reject);
    stream.end(() => resolve());
  });

const writeLine = (stream: WriteStream, value: unknown): Promise<void> =>
  new Promise((resolve, reject) => {
    stream.write(`${JSON.stringify(value)}\n`, (err) => (err ? reject(err) : resolve()));
  });

export const createWriter = async (outDir: string, format: OutputFormat): Promise<Writer> => {
  if (!["md", "json", "jsonl"].includes(format)) throw new OutputPathError(`Unknown format "${format}", use md, json or jsonl`);
  const root = path.resolve(outDir);
  if (root === path.parse(root).root) throw new OutputPathError("Refusing to write into the root of a drive");
  await mkdir(root, { recursive: true });

  let files = 0;
  const used = new Set<string>();
  const manifest: { url: string; title: string; file: string; chunks: number }[] = [];

  if (format === "jsonl") {
    const pagesStream = createWriteStream(safeJoin(root, "pages.jsonl"), { flags: "w" });
    const chunksStream = createWriteStream(safeJoin(root, "chunks.jsonl"), { flags: "w" });
    return {
      write: async (page) => {
        const { chunks, ...rest } = page;
        await writeLine(pagesStream, { ...rest, chunkCount: chunks.length });
        for (const chunk of chunks) {
          await writeLine(chunksStream, { url: page.finalUrl, title: page.title, ...chunk });
        }
        files++;
      },
      close: async () => {
        await Promise.all([endStream(pagesStream), endStream(chunksStream)]);
        return { files: 2, outDir: root };
      },
    };
  }

  const extension = format === "md" ? "md" : "json";
  return {
    write: async (page) => {
      let relative = urlToRelativePath(page.finalUrl, extension);
      // Two URLs can clean up to the same name, for example /a.html and /a
      if (used.has(relative.toLowerCase())) {
        const hash = createHash("sha256").update(page.finalUrl).digest("hex").slice(0, 8);
        relative = relative.replace(new RegExp(`\\.${extension}$`), `_${hash}.${extension}`);
      }
      used.add(relative.toLowerCase());

      const target = safeJoin(root, relative);
      await mkdir(path.dirname(target), { recursive: true });
      const content = format === "md" ? `${frontMatter(page)}\n${page.markdown}\n` : `${JSON.stringify(page, null, 2)}\n`;
      await writeFile(target, content, "utf8");
      manifest.push({ url: page.finalUrl, title: page.title, file: relative, chunks: page.chunks.length });
      files++;
    },
    close: async () => {
      await writeFile(safeJoin(root, "manifest.json"), `${JSON.stringify({ pages: manifest }, null, 2)}\n`, "utf8");
      return { files: files + 1, outDir: root };
    },
  };
};
