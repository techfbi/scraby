import { createHash } from "node:crypto";

// Query parameters that only track visitors and never change page content
const TRACKING_PARAMS = new Set(["fbclid", "gclid", "dclid", "msclkid", "mc_cid", "mc_eid", "yclid", "_ga", "_gl"]);

const isTrackingParam = (name: string): boolean =>
  name.toLowerCase().startsWith("utm_") || TRACKING_PARAMS.has(name.toLowerCase());

// Longest URL we accept. Very long URLs are usually traps or junk.
export const MAX_URL_LENGTH = 2048;

/**
 * Turns a link into one canonical form so the same page is not crawled twice.
 * Returns null for anything that is not a plain http or https URL.
 */
export const normalizeUrl = (input: string, base?: string): string | null => {
  const raw = input.trim();
  if (!raw || raw.length > MAX_URL_LENGTH) return null;

  let url: URL;
  try {
    url = base ? new URL(raw, base) : new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  // Never carry credentials found inside a link
  url.username = "";
  url.password = "";
  url.hash = "";

  const kept = [...url.searchParams.entries()].filter(([name]) => !isTrackingParam(name));
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  url.search = new URLSearchParams(kept).toString();

  const out = url.toString();
  return out.length > MAX_URL_LENGTH ? null : out;
};

/**
 * Converts a simple glob into an anchored regular expression.
 * "**" matches anything, "*" matches anything except "/", "?" matches one character.
 * Every other character is matched literally.
 */
export const globToRegExp = (glob: string): RegExp => {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] as string;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        source += ".*";
        i++;
      } else {
        source += "[^/]*";
      }
      // Collapse runs like "***" into one wildcard to avoid slow matching
      while (glob[i + 1] === "*") i++;
    } else if (ch === "?") {
      source += "[^/]";
    } else {
      source += ch.replace(/[.+^${}()|[\]\\/]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
};

export interface ScopeRules {
  /** Hosts the crawl may visit, lowercased */
  hosts: Set<string>;
  /** Also allow subdomains of the listed hosts */
  allowSubdomains: boolean;
  /** When set, the path and query must match one of these */
  include: RegExp[];
  /** Paths and queries matching any of these are skipped */
  exclude: RegExp[];
}

const hostAllowed = (host: string, rules: ScopeRules): boolean => {
  if (rules.hosts.has(host)) return true;
  if (!rules.allowSubdomains) return false;
  for (const allowed of rules.hosts) {
    if (host.endsWith(`.${allowed}`)) return true;
  }
  return false;
};

/** Decides whether a normalized URL belongs to the crawl */
export const isInScope = (href: string, rules: ScopeRules): boolean => {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (!hostAllowed(url.hostname.toLowerCase(), rules)) return false;

  const target = url.pathname + url.search;
  if (rules.include.length > 0 && !rules.include.some((re) => re.test(target))) return false;
  if (rules.exclude.some((re) => re.test(target))) return false;
  return true;
};

// File names Windows refuses to create, whatever the extension
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const MAX_SEGMENT_LENGTH = 80;
const MAX_SEGMENTS = 12;

const shortHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 10);

const safeSegment = (segment: string): string => {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // Keep the raw text when the segment is not valid percent encoding
  }
  let clean = decoded.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "_");
  if (!clean) clean = "_";
  const stem = clean.split(".")[0] ?? clean;
  if (WINDOWS_RESERVED.test(stem)) clean = `_${clean}`;
  if (clean.length > MAX_SEGMENT_LENGTH) clean = `${clean.slice(0, MAX_SEGMENT_LENGTH - 11)}_${shortHash(decoded)}`;
  return clean;
};

/**
 * Builds a relative file path for a page, for example
 * "https://example.com/docs/intro?x=1" becomes "example.com/docs/intro_<hash>.md".
 * Every segment is cleaned so the result can never leave the output folder.
 */
export const urlToRelativePath = (href: string, extension: string): string => {
  const url = new URL(href);
  const host = safeSegment(url.host.replace(":", "_"));

  const parts = url.pathname.split("/").filter((p) => p.length > 0);
  if (url.pathname.endsWith("/") || parts.length === 0) parts.push("index");

  let segments = parts.map(safeSegment);
  if (segments.length > MAX_SEGMENTS) {
    const rest = segments.slice(MAX_SEGMENTS - 1).join("/");
    segments = [...segments.slice(0, MAX_SEGMENTS - 1), `_${shortHash(rest)}`];
  }

  const lastIndex = segments.length - 1;
  let last = segments[lastIndex] as string;
  last = last.replace(/\.(html?|php|aspx?|jsp)$/i, "");
  if (url.search) last = `${last}_${shortHash(url.search)}`;
  segments[lastIndex] = `${last}.${extension}`;

  return [host, ...segments].join("/");
};
