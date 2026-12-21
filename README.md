# scraby

**A polite web crawler that turns websites into clean Markdown and ready-to-embed JSON chunks for LLM and RAG pipelines.**

[![CI](https://github.com/techfbi/scraby/actions/workflows/ci.yml/badge.svg)](https://github.com/techfbi/scraby/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%3E%3D22-brightgreen)

```bash
npx scraby https://docs.example.com --depth 2 --format jsonl
```

scraby reads a site the way a careful person would: it follows robots.txt, waits between requests, says who it is, and never wanders off the sites you point it at. What you get back is the main content of each page with menus, footers, cookie banners and scripts stripped out, split into chunks that keep their heading context.

## Contents

- [Features](#features)
- [Install](#install)
- [Quick start](#quick-start)
- [Web interface](#web-interface)
- [Output](#output)
- [Command line options](#command-line-options)
- [Using it as a library](#using-it-as-a-library)
- [Proxies](#proxies)
- [JavaScript heavy sites](#javascript-heavy-sites)
- [Politeness and ethics](#politeness-and-ethics)
- [Security](#security)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)

## Features

- **Clean content.** Finds the main part of each page and converts it to Markdown. Navigation, headers, footers, sidebars, forms, scripts and cookie banners are removed. Links and images become absolute URLs.
- **RAG ready chunks.** Splits each page by headings and paragraphs, keeps code blocks whole, adds overlap between chunks, and records the heading trail (`["Guide", "Install"]`) for every chunk.
- **Polite by default.** robots.txt is always respected (per [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309)), including `Crawl-delay`, `<meta name="robots">` and the `X-Robots-Tag` header. Requests to one host are spaced out, and `429` and `503` answers are retried with backoff that honours `Retry-After`.
- **Proxy rotation.** Load a proxy list, check which ones work, rotate between them, and drop proxies that keep failing. If every proxy fails, scraby stops rather than falling back to your own IP.
- **Optional JavaScript rendering.** Pages built by JavaScript can be rendered in headless Chromium through Playwright, either always or only when a page looks empty.
- **Safe on hostile input.** Blocks requests to private networks and cloud metadata addresses, caps download sizes (including compressed "zip bombs"), checks every redirect, and refuses pages built to hang or crash parsers.
- **Three output formats.** Markdown files with front matter, one JSON file per page, or JSONL files ready for an embedding job.
- **CLI and library.** Use it from the terminal or import it in TypeScript or JavaScript.

## Install

scraby needs **Node.js 22 or newer**.

```bash
# Run without installing
npx scraby --help

# Or install the command globally
npm install -g scraby

# Or add it to a project as a library
npm install scraby
```

From source:

```bash
git clone https://github.com/techfbi/scraby.git
cd scraby
npm install
npm run build
node dist/cli.js --help
```

## Quick start

Crawl a docs site two links deep and save Markdown files:

```bash
scraby https://docs.example.com
```

Only crawl the guide section, up to 50 pages, as JSONL for embedding:

```bash
scraby https://docs.example.com/guide/ --include "/guide/**" --max-pages 50 --format jsonl
```

Crawl several sites at once, including their subdomains:

```bash
scraby https://example.com https://example.org --subdomains --depth 3
```

See why pages were skipped:

```bash
scraby https://example.com --verbose
```

While it runs, scraby prints each saved page, then a summary:

```text
saved  https://docs.example.com/guide/
saved  https://docs.example.com/guide/install
skip   https://docs.example.com/admin  robots: Disallowed by robots.txt
Saved 2 pages to /home/me/scraby-output in 3.1s. Skipped: 1 robots.
```

Press **Ctrl+C** once to stop after the pages in flight are saved, or twice to quit at once.

## Web interface

Prefer clicking to typing? Start the web interface:

```bash
scraby ui
```

It opens a page in your browser. Paste a link, press **Crawl**, and pages appear on the left as they are saved. Each one opens in a clean reader view. You can also:

- switch to the raw **Markdown** or the **Chunks** a RAG pipeline would get
- filter pages by title or address, and move between them with <kbd>j</kbd> / <kbd>k</kbd>
- copy or download one page, or export everything as `.md` or `.jsonl`
- see why pages were skipped, in plain language, with a one click retry when a site redirects to another host (for example `example.com` to `www.example.com`)

**Options** sets the depth, the page limit (up to 500), subdomains and JavaScript rendering. The same politeness and security rules as the command line apply.

| Option | Default | Description |
| --- | --- | --- |
| `-p, --port <n>` | `7357` | Port on `127.0.0.1`. If the default is taken, a free port is used. |
| `--no-open` | | Print the address instead of opening the browser. |
| `--browser <channel>` | | Installed browser for JavaScript rendering, such as `chrome` or `msedge`. |
| `--proxies <file>` | | Proxy list, as for the command line. |
| `--user-agent <ua>` | `scraby/<version> (+repo)` | User-Agent header. |
| `--allow-private-network` | off | Allow crawling localhost and private networks. Only for your own sites. |

Press **Ctrl+C** in the terminal to stop it.

### Extract details into a table

Want specific details from every page, like the title, closing date and link of each job or scholarship? Open **Options**, tick **Extract details from each page**, and list the fields you want, one per line:

```text
Title
Date posted
Description
Link
Closing date
Eligibility
Salary: yearly, in USD
```

Text after a colon is a hint for that field. Results appear in the **Table** view, one row per listing, with closing dates marked as closed, closing soon, or how many days are left. Download them as CSV (opens in Excel) or JSON. Each page in the reader also shows its details.

scraby fills each field from the cheapest source that has it:

1. **The page itself, free.** The page address, the data many sites embed for search engines (schema.org `JobPosting`, `Event`, `Article` ...) and plainly written lines such as `Deadline: January 4th, 2027`.
2. **An AI model, only for what is still missing.** Pick one under **AI for details the page does not state plainly**, or choose **No AI** to stay completely free.

Pages that are lists, categories, menus or contact pages are skipped before any AI call. Untick **Only pages about one opportunity** to include them.

Under **Dates** you can leave out what you do not want:

- **Only open opportunities** (on by default) drops listings whose closing date has passed.
- **Posted** keeps listings posted in the last 7, 30 or 90 days, the last year, or between two dates.
- **Closing between two dates** keeps listings that close in that window.

A filter that needs a date adds that field to the table if your list lacks it. Pages whose dates the page states plainly are judged before any AI call, and links from pages left out by date are not followed, so a crawl does not drift into years-old posts. Pages without a date are kept.

#### AI keys

scraby reads keys only from `SCRABY_` environment variables, never from shared names like `GEMINI_API_KEY`, so other tools on your computer cannot pick up scraby's key and the other way round.

| Provider | Variable | Get a key |
| --- | --- | --- |
| Google Gemini (free tier) | `SCRABY_GEMINI_API_KEY` | [aistudio.google.com](https://aistudio.google.com) → Get API key |
| Groq (free tier) | `SCRABY_GROQ_API_KEY` | [console.groq.com/keys](https://console.groq.com/keys) |
| OpenRouter (free models) | `SCRABY_OPENROUTER_API_KEY` | [openrouter.ai/keys](https://openrouter.ai/keys) |
| Ollama, on your computer | none | [ollama.com](https://ollama.com) |

Set a key once, then open a new terminal so it takes effect:

```powershell
# Windows (PowerShell)
setx SCRABY_GEMINI_API_KEY "your-key"
```

```bash
# macOS / Linux: add this line to ~/.bashrc or ~/.zshrc
export SCRABY_GEMINI_API_KEY="your-key"
```

Keep keys out of project files and out of chats. scraby only sends a key to its provider, and never to the page in your browser.

The model is picked automatically from the ones your key can use. For Gemini that is the newest stable flash-lite model, which answers in seconds on the free tier, while the larger models are often busy or out of free quota. You can choose another under **Model**. Calls are paced to a few per minute and retried when the provider asks to slow down.

Free tiers have limits that change often, and some, such as Gemini's free tier, may use what you send to improve the provider's products. Only extract from public pages, and do not send anything private.

The interface only listens on your own machine (`127.0.0.1`). Other websites open in your browser cannot use it: every request needs a random key that only the interface page knows, and requests made under any other host name are refused.

## Output

Output goes to `./scraby-output` unless you pass `--out <dir>`.

### Markdown (`--format md`, the default)

One file per page, in folders that mirror the site, plus a `manifest.json` listing every page:

```text
scraby-output/
  docs.example.com/
    index.md
    guide/
      install.md
  manifest.json
```

Each file starts with front matter:

```markdown
---
url: "https://docs.example.com/guide/install"
title: "Install - Example Docs"
description: "How to install Example"
lang: "en"
fetched_at: "2026-12-07T10:00:00.000Z"
words: 412
---

# Install

Run the installer...
```

### JSON (`--format json`)

One JSON file per page with everything scraby knows about it: `url`, `finalUrl`, `depth`, `status`, `title`, `description`, `lang`, `canonical`, `markdown`, `wordCount`, `links`, `chunks`, `rendered` and `fetchedAt`.

### JSONL (`--format jsonl`)

Two files, one JSON object per line, ready for an embedding pipeline:

- `pages.jsonl`: one line per page, without the chunks
- `chunks.jsonl`: one line per chunk

```json
{"url":"https://docs.example.com/guide/install","title":"Install - Example Docs","index":0,"headings":["Install","Linux"],"text":"Run the installer...","chars":1834}
```

Chunk size and overlap are set with `--chunk-size` (default 2000 characters) and `--chunk-overlap` (default 200). Chunks never mix sections, and code blocks are only split when they alone are larger than the chunk size.

## Command line options

```text
scraby [options] <urls...>
```

| Option | Default | What it does |
| --- | --- | --- |
| `-d, --depth <n>` | `2` | Link hops from the start URLs. `0` fetches only the start URLs. |
| `-m, --max-pages <n>` | `100` | Most pages to save. |
| `-c, --concurrency <n>` | `4` | Requests in flight at once, across all hosts. |
| `--delay <ms>` | `1000` | Least time between requests to one host. A larger robots.txt `Crawl-delay` wins. |
| `-o, --out <dir>` | `scraby-output` | Output folder. |
| `-f, --format <format>` | `md` | `md`, `json` or `jsonl`. |
| `--include <glob>` | | Only crawl paths matching this glob. Repeat it for several. |
| `--exclude <glob>` | | Skip paths matching this glob. Repeat it for several. |
| `--subdomains` | off | Also crawl subdomains of the start hosts. |
| `--host <host>` | | Another host the crawl may visit. Repeatable. |
| `--render <mode>` | `never` | `never`, `auto` (only pages that look empty) or `always`. |
| `--browser <channel>` | | Installed browser to render with, such as `chrome` or `msedge`. |
| `--proxies <file>` | | File with one proxy per line. |
| `--no-proxy-check` | | Skip testing proxies before the crawl. |
| `--user-agent <ua>` | `scraby/<version> (+https://github.com/techfbi/scraby)` | User-Agent header. |
| `--timeout <ms>` | `15000` | Time limit for each request. |
| `--max-bytes <n>` | `5242880` | Largest page accepted, in bytes (after decompression). |
| `--retries <n>` | `2` | Extra attempts after timeouts, network errors, `429` and `5xx`. |
| `--chunk-size <chars>` | `2000` | Target chunk size. |
| `--chunk-overlap <chars>` | `200` | Text repeated from the previous chunk. |
| `--no-chunks` | | Do not split pages into chunks. |
| `--allow-private-network` | off | Allow localhost and private networks. Only for sites you run. |
| `-v, --verbose` | off | Print every skipped page and why. |
| `-q, --quiet` | off | Print only the summary. |

**Globs** match the URL path and query, for example `/docs/**`:

- `*` matches anything except `/`
- `**` matches anything
- `?` matches one character

**Exit codes:**

- `0`: the crawl finished
- `1`: the crawl failed (for example, every proxy failed)
- `2`: the options are invalid

## Using it as a library

```ts
import { crawl } from "scraby";

const pages = [];

const summary = await crawl({
  startUrls: ["https://docs.example.com/"],
  maxDepth: 2,
  maxPages: 50,
  include: ["/guide/**"],
  chunk: { maxChars: 1500, overlap: 150 },
  onPage: async (page) => {
    // page.markdown, page.chunks, page.title, page.links ...
    pages.push(page);
  },
  onIssue: (issue) => console.warn(issue.reason, issue.url, issue.message),
});

console.log(`Saved ${summary.pages} pages, ${summary.issues} skipped`);
```

The `crawl` options mirror the CLI flags (`maxDepth`, `maxPages`, `concurrency`, `delayMs`, `include`, `exclude`, `allowSubdomains`, `extraHosts`, `render`, `browserChannel`, `userAgent`, `proxies`, `checkProxies`, `timeoutMs`, `maxBytes`, `retries`, `allowPrivateNetwork`, `chunk`). There's also a `signal` option, so an `AbortController` can stop the crawl.

**Pieces you can use on their own:**

| Export | Use |
| --- | --- |
| `extract(html, url)` | Main content as Markdown, plus title, description, links and robots directives. |
| `chunkMarkdown(markdown, { maxChars, overlap })` | Heading-aware chunks. |
| `createWriter(dir, "md" \| "json" \| "jsonl")` | The same writers the CLI uses. |
| `createFetcher(options)` | The guarded HTTP client, with size limits, redirect checks, retries and proxy support. |
| `parseProxyList(text)`, `createProxyPool(list)` | Proxy parsing and rotation. |
| `normalizeUrl(url)`, `isBlockedAddress(ip)` | URL and address helpers. |

**Errors you may want to catch:**

- `CrawlConfigError`: invalid options
- `NoHealthyProxyError`: no proxy works
- `RenderUnavailableError`: Playwright is missing while `render: "always"`

Problems with single pages never throw. They are reported through `onIssue` with one of these reasons:

- `robots`
- `noindex`
- `fetch`
- `render`
- `duplicate`
- `extract`
- `error`

## Proxies

Put one proxy per line in a file. Blank lines and lines starting with `#` are ignored.

```text
# proxies.txt
http://203.0.113.10:8080
https://user:password@proxy.example.com:443
198.51.100.7:3128
198.51.100.8:3128:user:password
```

```bash
scraby https://example.com --proxies proxies.txt
```

You can also set the `SCRABY_PROXIES` environment variable to a comma-separated list. There is deliberately no flag for passing a proxy on the command line, because credentials there end up in your shell history and in the process list.

How proxies are used:

- **Checked first.** Before the crawl, every proxy is tested once and dead ones are dropped. `--no-proxy-check` skips this.
- **Rotated.** Requests take turns across the working proxies, including robots.txt requests.
- **Dropped after repeated failures.** A proxy that fails three times in a row is removed. A page that failed because of its proxy is retried on another one.
- **Never bypassed.** If every proxy is gone, the crawl stops with an error. It never continues on a direct connection that would expose your IP.
- **Credentials stay hidden.** Passwords are masked in every message scraby prints.

HTTP and HTTPS proxies are supported. SOCKS proxies are not.

## JavaScript heavy sites

Some sites send an empty page and build the content with JavaScript. For those, install Playwright in the same place as scraby, and a browser:

```bash
# scraby installed globally
npm install -g playwright
npx playwright install chromium

# scraby used as a library in a project
npm install playwright
npx playwright install chromium
```

If you already have Chrome or Edge, you can skip the browser download and use `--browser chrome` or `--browser msedge` instead.

```bash
# Render only pages that look empty without JavaScript
scraby https://app.example.com --render auto

# Render every page, using installed Chrome
scraby https://app.example.com --render always --browser chrome
```

Rendering keeps the same protections as normal fetching. The browser never connects to the network itself: every request it makes is sent through scraby's fetcher, so the address checks, size limits, proxies and robots-checked redirects all still apply. Rendering also has these limits:

- **GET only.** Scripts cannot submit forms or call APIs that change data.
- **Nothing heavy.** Images, media and fonts are not loaded.
- **Per-page budget.** One page may make at most 150 requests and download at most four times `--max-bytes`.
- **No leaving the page.** Scripts cannot navigate to other pages, open WebSockets or register service workers.

## Politeness and ethics

scraby is built for collecting public content responsibly, for example documentation for a RAG assistant or research datasets. By design:

- **robots.txt is always respected.** There is no option to ignore it. If robots.txt cannot be read because of a server error, timeout or rate limit, the site is treated as off limits, as RFC 9309 asks. A missing robots.txt (404) allows crawling.
- **It says who it is.** The default User-Agent names scraby and links to this page, so site owners can find out what it is and block it if they want.
- **It is gentle.** By default it waits 1 second between requests to the same host and runs 4 requests at once across all hosts. A site's `Crawl-delay` makes it slower (capped at 30 seconds), never faster.
- **It respects opt-outs on pages too.** `noindex` pages are not saved, and links on `nofollow` pages are not followed.
- **It has no evasion features.** It does not solve CAPTCHAs, fake browser fingerprints or get around bot protection.

You are still responsible for how you use it. Check a site's terms of service, respect copyright and privacy law, and do not collect personal data you have no right to.

## Security

Crawlers fetch content that strangers control, so scraby treats every response as hostile:

- **No access to internal networks (SSRF protection).** Requests to localhost, private ranges (`10.x`, `192.168.x`, ...), link-local and cloud metadata addresses (`169.254.169.254`) and other reserved ranges are refused. Every DNS answer is checked at connect time, so a public-looking name that resolves to an internal address is also blocked. `--allow-private-network` turns this off for your own sites.
- **Every redirect is checked.** Each hop is checked against the address rules, the crawl scope and robots.txt, and there are at most 5 hops.
- **Size limits.** The size cap applies after decompression, so a tiny gzip that expands to gigabytes is stopped early.
- **Time limits.** Each request has a time limit, and pages built to make parsers hang (long whitespace runs, extreme nesting) are capped or refused.
- **Safe file names.** Output files are named from URLs in a way that cannot escape the output folder, whatever the URL contains.
- **Safe Markdown links.** `javascript:` and other unsafe links are dropped from the Markdown output.
- **Local only web interface.** `scraby ui` listens on `127.0.0.1` only, needs a per run random key on every request, refuses other host names (DNS rebinding) and cross-site requests, and shows crawled pages under a strict Content-Security-Policy with any raw HTML escaped.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Limits

- **Only HTML is saved.** PDFs, images and other files are skipped.
- **Character set comes from the `Content-Type` header,** with UTF-8 as the fallback. `<meta charset>` is not read yet.
- **No logins.** Cookies are not stored and logged-in areas are not supported.
- **Sitemaps are not used** to find pages yet.
- **Proxy DNS check timing.** With a proxy, the proxy resolves hostnames itself. scraby checks the name just before each request, but a DNS answer that changes in that moment cannot be seen. If you need a hard guarantee, use proxies that block internal addresses themselves.

## Troubleshooting

**"Saved 0 pages"**
Run again with `--verbose` to see why each page was skipped.

**"points to a local or private address"**
The start URL is on your machine or a private network. If it's your own site, add `--allow-private-network`.

**Every page is skipped as `robots`**
The site's robots.txt disallows the path, or robots.txt could not be fetched. `--verbose` shows which.

**"JavaScript rendering needs Playwright"**
Install it as shown in [JavaScript heavy sites](#javascript-heavy-sites), or use `--browser chrome` with an installed Chrome.

**"Every proxy has failed"**
None of your proxies could reach the site. Check the list, or run without proxies.

## Contributing

Bug reports and pull requests are welcome. To work on scraby:

```bash
git clone https://github.com/techfbi/scraby.git
cd scraby
npm install
npm run check   # typecheck and the full test suite
```

Please add a test for every fix, and run `npm run check` before opening a pull request. The browser tests use an installed Chrome and skip themselves when none is found.

## License

[MIT](LICENSE)
