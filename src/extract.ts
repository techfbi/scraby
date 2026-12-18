import * as cheerio from "cheerio";
import { Text, type AnyNode, type ParentNode } from "domhandler";
import TurndownService from "turndown";
import { normalizeUrl } from "./url.js";

export interface Extracted {
  title: string;
  description: string;
  lang: string;
  canonical: string | null;
  markdown: string;
  text: string;
  wordCount: number;
  /** Links found on the page, normalized and unique, in page order */
  links: string[];
  /** Directives from <meta name="robots"> or a meta tag for our agent */
  robots: { noindex: boolean; nofollow: boolean };
  /** Little text but signs of a JavaScript app; a browser render may help */
  looksClientRendered: boolean;
  /** schema.org items the page embeds as JSON-LD, flattened from @graph, size capped */
  structured: Record<string, unknown>[];
}

// Caps for embedded JSON-LD, which pages control: blocks read, size of each,
// items kept, and how deep and wide the kept data may be
const JSONLD_MAX_BLOCKS = 20;
const JSONLD_MAX_BLOCK_CHARS = 512 * 1024;
const JSONLD_MAX_ITEMS = 50;
const JSONLD_MAX_DEPTH = 6;
const JSONLD_MAX_ARRAY = 25;
const JSONLD_MAX_STRING = 10_000;

/** Copies JSON-LD data with limits on depth, array length and string length */
const pruneJson = (value: unknown, depth: number): unknown => {
  if (typeof value === "string") return value.length > JSONLD_MAX_STRING ? value.slice(0, JSONLD_MAX_STRING) : value;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (depth >= JSONLD_MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, JSONLD_MAX_ARRAY)
      .map((v) => pruneJson(v, depth + 1))
      .filter((v) => v !== undefined);
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      const pruned = pruneJson(v, depth + 1);
      if (pruned !== undefined) out[k] = pruned;
    }
    return out;
  }
  return undefined;
};

const readJsonLd = ($: cheerio.CheerioAPI): Record<string, unknown>[] => {
  const items: Record<string, unknown>[] = [];
  const push = (node: unknown): void => {
    if (items.length >= JSONLD_MAX_ITEMS || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const n of node) push(n);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj["@graph"])) {
      push(obj["@graph"]);
      return;
    }
    const pruned = pruneJson(obj, 0);
    if (pruned && typeof pruned === "object" && !Array.isArray(pruned)) items.push(pruned as Record<string, unknown>);
  };
  $('script[type="application/ld+json" i]')
    .slice(0, JSONLD_MAX_BLOCKS)
    .each((_i, el) => {
      const raw = $(el).text();
      if (raw.length > JSONLD_MAX_BLOCK_CHARS) return;
      try {
        push(JSON.parse(raw));
      } catch {
        // Broken JSON-LD is common; ignore that block
      }
    });
  return items;
};

// Parts of a page that are never main content
const NOISE = [
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "object",
  "embed",
  "svg",
  "canvas",
  "form",
  "button",
  "input",
  "select",
  "textarea",
  "nav",
  "header",
  "footer",
  "aside",
  "dialog",
  "[role=navigation]",
  "[role=banner]",
  "[role=contentinfo]",
  "[role=complementary]",
  "[role=dialog]",
  "[aria-hidden=true]",
  "[hidden]",
  "[id*=cookie i]",
  "[class*=cookie i]",
].join(",");

const MAIN_CANDIDATES = ["main", "article", "[role=main]", "#content", "#main", ".content", ".post", ".article"];
const MIN_MAIN_TEXT = 200;

// Link schemes that are safe to keep in Markdown output
const SAFE_LINK = /^(https?:|mailto:)/i;

const createTurndown = (): TurndownService => {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "_",
  });
  // Drop images that are inline data or have no usable address
  td.addRule("safeImages", {
    filter: "img",
    replacement: (_content, node) => {
      const el = node as unknown as { getAttribute: (n: string) => string | null };
      const src = el.getAttribute("src") ?? "";
      if (!/^https?:/i.test(src)) return "";
      const alt = (el.getAttribute("alt") ?? "").replace(/[[\]\n]/g, " ").trim();
      return `![${alt}](${src})`;
    },
  });
  // Keep link text but drop links with unsafe schemes such as javascript:
  td.addRule("safeLinks", {
    filter: (node) => node.nodeName === "A",
    replacement: (content, node) => {
      const href = (node as unknown as { getAttribute: (n: string) => string | null }).getAttribute("href") ?? "";
      const text = content.trim();
      if (!text) return "";
      const isBlock = text.includes("\n");
      if (!SAFE_LINK.test(href)) return isBlock ? `\n\n${text}\n\n` : text;
      const target = href.replace(/[()\s]/g, (c) => encodeURIComponent(c));
      return isBlock ? `\n\n${linkBlock(text, target)}\n\n` : `[${text}](${target})`;
    },
  });
  return td;
};

// A line that holds only an image, possibly inside a link
const IMAGE_ONLY = /^\[?!\[[^\]]*\]\([^)]*\)(?:\]\([^)]*\))?$/;
const LINE_PREFIX = /^(\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)?)(.*)$/;

/**
 * Cards on many sites wrap a whole block (image, heading, text) in one link.
 * Markdown links cannot hold blocks, so wrapping it in [...] gives broken
 * output. Instead, link the heading, or else the first line of text, and keep
 * the rest of the block as it is.
 */
const linkBlock = (block: string, href: string): string => {
  const lines = block.split("\n");
  const usable = (line: string): boolean => {
    const body = (LINE_PREFIX.exec(line)?.[2] ?? "").trim();
    return body.length > 0 && !IMAGE_ONLY.test(body) && !body.includes("](");
  };
  let pick = lines.findIndex((line) => /^#{1,6}\s/.test(line) && usable(line));
  if (pick < 0) pick = lines.findIndex(usable);
  if (pick < 0) return `${block}\n\n[${href}](${href})`;
  const [, prefix = "", body = ""] = LINE_PREFIX.exec(lines[pick] as string) ?? [];
  lines[pick] = `${prefix}[${body.trim()}](${href})`;
  return lines.join("\n");
};

const turndown = createTurndown();

const parseRobotsMeta = ($: cheerio.CheerioAPI, agentToken: string): { noindex: boolean; nofollow: boolean } => {
  const directives: string[] = [];
  $("meta[name]").each((_i, el) => {
    const name = ($(el).attr("name") ?? "").toLowerCase();
    if (name === "robots" || name === agentToken.toLowerCase()) {
      directives.push(...($(el).attr("content") ?? "").toLowerCase().split(",").map((d) => d.trim()));
    }
  });
  const none = directives.includes("none");
  return { noindex: none || directives.includes("noindex"), nofollow: none || directives.includes("nofollow") };
};

// Line by line trimming instead of a regex like /[ \t]+\n/, which takes
// quadratic time on long runs of spaces
const tidyMarkdown = (md: string): string =>
  md
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

// Longest whitespace run kept. Real pages never need more, and very long runs
// make Markdown conversion take quadratic time inside the converter.
const MAX_WHITESPACE_RUN = 100;
const capWhitespace = (html: string): string =>
  html.replace(/\s{101,}/g, (run) => run.slice(0, MAX_WHITESPACE_RUN));

// Deepest element nesting kept. Deeper parts are replaced by their text so
// recursive steps later (serializing, converting) cannot overflow the stack.
const MAX_DEPTH = 256;

export class ExtractError extends Error {
  readonly code = "SCRABY_EXTRACT";
  constructor(message: string) {
    super(message);
    this.name = "ExtractError";
  }
}

// Tags that never nest, or that browsers close by themselves when the next one starts
const NON_NESTING = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
  "p", "li", "dt", "dd", "option", "optgroup", "tr", "td", "th", "thead", "tbody", "tfoot", "rt", "rp",
]);
const MAX_RAW_DEPTH = 1000;

/**
 * Rough nesting depth of raw HTML, found with one linear scan. HTML parsers
 * take quadratic time on extremely deep nesting, so such pages are refused
 * before parsing. Real pages stay far below the limit.
 */
export const estimateDepth = (html: string): number => {
  let depth = 0;
  let max = 0;
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)[^>]*>/g;
  for (let m = tag.exec(html); m !== null; m = tag.exec(html)) {
    const name = (m[2] as string).toLowerCase();
    if (NON_NESTING.has(name) || m[0].endsWith("/>")) continue;
    if (m[1]) depth = Math.max(0, depth - 1);
    else if (++depth > max) max = depth;
  }
  return max;
};

const isParent = (node: AnyNode): node is ParentNode & AnyNode => Array.isArray((node as { children?: unknown }).children);

/** Text of a subtree, collected with a loop instead of recursion */
const textOf = (start: AnyNode): string => {
  const parts: string[] = [];
  const stack: AnyNode[] = [start];
  while (stack.length > 0) {
    const node = stack.pop() as AnyNode;
    if (node.type === "text") parts.push((node as Text).data);
    else if (isParent(node) && node.type !== "script" && node.type !== "style") {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as AnyNode);
    }
  }
  return parts.join(" ");
};

const flattenDeepNesting = (root: AnyNode): void => {
  const stack: [AnyNode, number][] = [[root, 0]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [AnyNode, number];
    if (!isParent(node)) continue;
    if (depth >= MAX_DEPTH) {
      const text = new Text(textOf(node));
      text.parent = node;
      node.children = [text];
      continue;
    }
    for (const child of node.children) stack.push([child as AnyNode, depth + 1]);
  }
};

type Selection = ReturnType<cheerio.CheerioAPI>;

/**
 * The element holding the main content for one selector, or null.
 * One match is used as it is. Several matches are either one post with
 * small extras (related posts), where the clearly largest one wins, or a
 * list of similar cards (a category page), where their shared container
 * is the content.
 */
const mainCandidate = ($: cheerio.CheerioAPI, body: Selection, selector: string): Selection | null => {
  const all = body.find(selector);
  if (all.length === 0) return null;
  const enough = (el: Selection): boolean => el.text().trim().length >= MIN_MAIN_TEXT;
  if (all.length === 1) return enough(all) ? all : null;

  const sizes = all.map((_i, el) => $(el).text().trim().length).get() as number[];
  const total = sizes.reduce((a, b) => a + b, 0);
  const largest = sizes.indexOf(Math.max(...sizes));
  if ((sizes[largest] ?? 0) >= total * 0.6) {
    const one = all.eq(largest);
    return enough(one) ? one : null;
  }
  let shared = all.first().parent();
  while (shared.length && shared.find(selector).length < all.length) shared = shared.parent();
  return shared.length && enough(shared) ? shared : null;
};

export const extract = (html: string, pageUrl: string, agentToken = "scraby"): Extracted => {
  if (estimateDepth(html) > MAX_RAW_DEPTH) {
    throw new ExtractError(`Page nesting is deeper than ${MAX_RAW_DEPTH} levels, refusing to parse it`);
  }
  const $ = cheerio.load(capWhitespace(html));
  flattenDeepNesting($.root()[0] as AnyNode);

  // A <base href> changes how relative links resolve, but only to http(s)
  const baseHref = $("base[href]").first().attr("href");
  const base = (baseHref && normalizeUrl(baseHref, pageUrl)) || pageUrl;

  const title = ($("title").first().text() || $("meta[property='og:title']").attr("content") || $("h1").first().text() || "")
    .replace(/\s+/g, " ")
    .trim();
  const description = ($("meta[name='description']").attr("content") || $("meta[property='og:description']").attr("content") || "")
    .replace(/\s+/g, " ")
    .trim();
  const lang = ($("html").attr("lang") ?? "").trim();
  const canonicalHref = $("link[rel='canonical']").attr("href");
  const canonical = canonicalHref ? normalizeUrl(canonicalHref, base) : null;
  const robots = parseRobotsMeta($, agentToken);

  // Links come from the whole page, before noise is removed, so navigation still guides the crawl
  const links: string[] = [];
  const seen = new Set<string>();
  $("a[href]").each((_i, el) => {
    const rel = ($(el).attr("rel") ?? "").toLowerCase().split(/\s+/);
    if (rel.includes("nofollow")) return;
    const href = normalizeUrl($(el).attr("href") ?? "", base);
    // Cloudflare helper paths (email protection, challenges) are never pages
    if (href && new URL(href).pathname.startsWith("/cdn-cgi/")) return;
    if (href && !seen.has(href)) {
      seen.add(href);
      links.push(href);
    }
  });

  const scriptCount = $("script").length;
  const appRoot = $("#root, #app, #__next, #__nuxt, [data-reactroot]").length > 0;
  // Read before noise removal, which drops every script tag
  const structured = readJsonLd($);

  $(NOISE).remove();
  // Permalink anchors that docs generators put inside headings (¶, #, §, link icons)
  $("a.headerlink, a.anchor, a.heading-anchor, a.hash-link, a[aria-hidden=true]").remove();
  $("h1 a, h2 a, h3 a, h4 a, h5 a, h6 a").each((_i, el) => {
    const label = $(el).text().trim();
    if (label === "" || /^[¶#§🔗]$/u.test(label)) $(el).remove();
  });
  $("*")
    .contents()
    .filter((_i, node) => node.type === "comment")
    .remove();

  // Make links and images absolute so the Markdown stands on its own
  $("a[href]").each((_i, el) => {
    const abs = normalizeUrl($(el).attr("href") ?? "", base);
    if (abs) $(el).attr("href", abs);
    else if (!/^mailto:/i.test($(el).attr("href") ?? "")) $(el).removeAttr("href");
  });
  $("img[src]").each((_i, el) => {
    const abs = normalizeUrl($(el).attr("src") ?? "", base);
    if (abs) $(el).attr("src", abs);
    else $(el).removeAttr("src");
  });

  // cheerio.load always wraps input in <html><body>, even for fragments
  const body: Selection = $("body");
  let root: Selection = body;
  for (const selector of MAIN_CANDIDATES) {
    const candidate = mainCandidate($, body, selector);
    if (candidate) {
      root = candidate;
      break;
    }
  }

  const markdown = tidyMarkdown(turndown.turndown(root.html() ?? ""));
  const text = root.text().replace(/\s+/g, " ").trim();
  const wordCount = text ? text.split(" ").length : 0;

  // Links in the main content come first, menus and footers after, so a
  // crawl with a page limit reaches the posts a page lists before the
  // site's navigation. Hrefs here were made absolute with the same
  // normalizeUrl, so they compare equal to the collected links.
  const inContent = new Set<string>();
  root.find("a[href]").each((_i, el) => {
    const href = $(el).attr("href");
    if (href) inContent.add(href);
  });
  const orderedLinks = [...links.filter((l) => inContent.has(l)), ...links.filter((l) => !inContent.has(l))];

  return {
    title,
    description,
    lang,
    canonical,
    markdown,
    text,
    wordCount,
    links: orderedLinks,
    robots,
    looksClientRendered: text.length < MIN_MAIN_TEXT && (appRoot || scriptCount > 3),
    structured,
  };
};
