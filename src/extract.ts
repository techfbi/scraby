import * as cheerio from "cheerio";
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
}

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
      if (!SAFE_LINK.test(href)) return text;
      return `[${text}](${href.replace(/[()\s]/g, (c) => encodeURIComponent(c))})`;
    },
  });
  return td;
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

const tidyMarkdown = (md: string): string =>
  md
    .replace(/ /g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export const extract = (html: string, pageUrl: string, agentToken = "scraby"): Extracted => {
  const $ = cheerio.load(html);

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
    if (href && !seen.has(href)) {
      seen.add(href);
      links.push(href);
    }
  });

  const scriptCount = $("script").length;
  const appRoot = $("#root, #app, #__next, #__nuxt, [data-reactroot]").length > 0;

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
  const body = $("body");
  let root = body;
  for (const selector of MAIN_CANDIDATES) {
    const candidate = body.find(selector).first();
    if (candidate.length && candidate.text().trim().length >= MIN_MAIN_TEXT) {
      root = candidate;
      break;
    }
  }

  const markdown = tidyMarkdown(turndown.turndown(root.html() ?? ""));
  const text = root.text().replace(/\s+/g, " ").trim();
  const wordCount = text ? text.split(" ").length : 0;

  return {
    title,
    description,
    lang,
    canonical,
    markdown,
    text,
    wordCount,
    links,
    robots,
    looksClientRendered: text.length < MIN_MAIN_TEXT && (appRoot || scriptCount > 3),
  };
};
