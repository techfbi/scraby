import { describe, expect, it } from "vitest";
import { chunkMarkdown } from "../src/chunk.js";
import { estimateDepth, extract, ExtractError } from "../src/extract.js";

const page = (body: string, head = "") =>
  `<!doctype html><html lang="en"><head><title> Test  Page </title>${head}</head><body>${body}</body></html>`;

const longText = "Scraby turns web pages into clean Markdown for retrieval. ".repeat(6);

describe("extract", () => {
  it("pulls title, description, language and main content", () => {
    const out = extract(
      page(
        `<nav><a href="/home">Home</a></nav>
         <header>Site header</header>
         <main><h1>Guide</h1><p>${longText}</p><h2>Install</h2><pre><code>npm i scraby</code></pre></main>
         <footer>Copyright</footer>
         <script>alert(1)</script>`,
        `<meta name="description" content="A  test page"><link rel="canonical" href="/canon?utm_source=x">`,
      ),
      "https://example.com/docs/",
    );
    expect(out.title).toBe("Test Page");
    expect(out.description).toBe("A test page");
    expect(out.lang).toBe("en");
    expect(out.canonical).toBe("https://example.com/canon");
    expect(out.markdown).toContain("# Guide");
    expect(out.markdown).toContain("## Install");
    expect(out.markdown).toContain("npm i scraby");
    expect(out.markdown).not.toContain("Site header");
    expect(out.markdown).not.toContain("Copyright");
    expect(out.markdown).not.toContain("alert");
    expect(out.wordCount).toBeGreaterThan(50);
  });

  it("collects links from the whole page, absolute and unique, skipping nofollow", () => {
    const out = extract(
      page(`<nav><a href="/a">A</a></nav><p><a href="b#x">B</a><a href="/a">A again</a>
        <a href="https://other.com/c">C</a><a rel="nofollow ugc" href="/spam">spam</a>
        <a href="javascript:alert(1)">js</a><a href="mailto:x@y.z">mail</a></p>`),
      "https://example.com/dir/page",
    );
    expect(out.links).toEqual(["https://example.com/a", "https://example.com/dir/b", "https://other.com/c"]);
  });

  it("honours <base href> but only for web URLs", () => {
    expect(extract(page(`<a href="x">x</a>`, `<base href="https://cdn.example.com/root/">`), "https://example.com/").links).toEqual([
      "https://cdn.example.com/root/x",
    ]);
    expect(extract(page(`<a href="x">x</a>`, `<base href="javascript:alert(1)//">`), "https://example.com/a/").links).toEqual([
      "https://example.com/a/x",
    ]);
  });

  it("keeps Markdown output free of unsafe links and inline data images", () => {
    const out = extract(
      page(`<main><p>${longText}</p>
        <p><a href="javascript:alert(1)">click me</a> and <a href="/ok">ok</a></p>
        <img src="data:image/png;base64,AAAA" alt="inline"><img src="/pic.png" alt="real [pic]"></main>`),
      "https://example.com/",
    );
    expect(out.markdown).toContain("click me");
    expect(out.markdown).not.toMatch(/javascript:/i);
    expect(out.markdown).toContain("[ok](https://example.com/ok)");
    expect(out.markdown).not.toContain("data:image");
    expect(out.markdown).toContain("![real  pic](https://example.com/pic.png)");
  });

  it("reads robots meta directives for all bots and for scraby", () => {
    expect(extract(page("hi", `<meta name="robots" content="noindex, follow">`), "https://e.com/").robots).toEqual({
      noindex: true,
      nofollow: false,
    });
    expect(extract(page("hi", `<meta name="scraby" content="none">`), "https://e.com/").robots).toEqual({
      noindex: true,
      nofollow: true,
    });
    expect(extract(page("hi", `<meta name="otherbot" content="none">`), "https://e.com/").robots).toEqual({
      noindex: false,
      nofollow: false,
    });
  });

  it("drops permalink anchors from headings", () => {
    const out = extract(
      page(`<main><h1>Guide<a class="headerlink" href="#guide">¶</a></h1><h2 id="x">Setup <a href="#x">#</a></h2>
        <h3><a href="/real">Real link heading</a></h3><p>${longText}</p></main>`),
      "https://example.com/",
    );
    expect(out.markdown).toContain("# Guide\n");
    expect(out.markdown).toContain("## Setup\n");
    expect(out.markdown).toContain("### [Real link heading](https://example.com/real)");
  });

  it("spots pages that are probably rendered by JavaScript", () => {
    expect(extract(page(`<div id="root"></div><script src="/app.js"></script>`), "https://e.com/").looksClientRendered).toBe(true);
    expect(extract(page(`<main><p>${longText}</p></main>`), "https://e.com/").looksClientRendered).toBe(false);
  });

  it("copes with broken and hostile HTML", () => {
    const nasty = `<div><p>unclosed <b>bold <i>${"<div>".repeat(900)}deep</p><!-- comment --><scr<script>ipt>x</script>`;
    const out = extract(nasty, "https://e.com/");
    expect(out.markdown).toContain("deep");
    expect(out.markdown).not.toContain("comment");
  });
});

describe("chunkMarkdown", () => {
  const md = [
    "# Guide",
    "",
    "Intro paragraph.",
    "",
    "## Install",
    "",
    "Run the installer.",
    "",
    "```bash",
    "npm i scraby",
    "",
    "scraby --help",
    "```",
    "",
    "### Windows",
    "",
    "Use PowerShell.",
    "",
    "## Usage",
    "",
    "Call it.",
  ].join("\n");

  it("keeps heading trails and never mixes sections", () => {
    const chunks = chunkMarkdown(md, { maxChars: 500, overlap: 0 });
    expect(chunks.map((c) => c.headings)).toEqual([["Guide"], ["Guide", "Install"], ["Guide", "Install", "Windows"], ["Guide", "Usage"]]);
    expect(chunks[1]?.text).toContain("npm i scraby\n\nscraby --help");
    expect(chunks.map((c) => c.index)).toEqual([0, 1, 2, 3]);
  });

  it("respects the size limit on long sections and adds overlap", () => {
    const long = `# Big\n\n${Array.from({ length: 40 }, (_, i) => `Sentence number ${i} talks about crawling politely.`).join(" ")}`;
    const chunks = chunkMarkdown(long, { maxChars: 400, overlap: 80 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.chars).toBeLessThanOrEqual(400 + 10);
    // Each later chunk starts with words from the end of the previous one
    const firstEnd = chunks[0]!.text.slice(-30).split(" ").pop()!;
    expect(chunks[1]!.text).toContain(firstEnd);
  });

  it("keeps heading trails as plain text", () => {
    const chunks = chunkMarkdown("# The [Guide](https://x.dev/g) **now**\n\nBody text.");
    expect(chunks[0]?.headings).toEqual(["The Guide now"]);
  });

  it("returns nothing for empty input", () => {
    expect(chunkMarkdown("")).toEqual([]);
    expect(chunkMarkdown("\n\n   \n")).toEqual([]);
  });
});

describe("hostile input", () => {
  it("keeps every card of a listing page as content, not just the first", () => {
    const card = (n: number) => `<article><h2><a href="/post-${n}">Post ${n}</a></h2><p>${longText}</p></article>`;
    const out = extract(
      page(`<nav><a href="/">Home</a></nav><div class="wrap"><div class="grid">${card(1)}${card(2)}${card(3)}</div></div><aside><p>${longText}</p></aside>`),
      "https://example.com/category/x/",
    );
    expect(out.markdown).toContain("Post 1");
    expect(out.markdown).toContain("Post 3");
    expect(out.links.slice(0, 3)).toEqual(["https://example.com/post-1", "https://example.com/post-2", "https://example.com/post-3"]);
  });

  it("picks the post itself when a page also has small related-post cards", () => {
    const out = extract(
      page(
        `<article><h1>The real post</h1><p>${longText.repeat(4)}</p></article>` +
          `<article><h3>Related one</h3><p>Short teaser text for a related post that is long enough.</p></article>` +
          `<article><h3>Related two</h3><p>Another short teaser text for a different related post.</p></article>`,
      ),
      "https://example.com/post/",
    );
    expect(out.markdown).toContain("# The real post");
    expect(out.markdown).not.toContain("Related one");
  });

  it("skips Cloudflare helper links", () => {
    const out = extract(page(`<main><p>${longText}</p><a href="/cdn-cgi/l/email-protection#abc">email</a><a href="/real">real</a></main>`), "https://example.com/");
    expect(out.links).toEqual(["https://example.com/real"]);
  });

  it("lists links from the main content before menu and footer links", () => {
    const out = extract(
      page(
        `<header><nav><a href="/">Home</a><a href="/contact">Contact</a><a href="/blog/">Blog</a></nav></header>
         <main><h1>Fellowships</h1><p>${longText}</p><a href="/post-1">Post 1</a><a href="/post-2">Post 2</a><a href="/contact">Contact</a></main>
         <footer><a href="/privacy">Privacy</a></footer>`,
      ),
      "https://example.com/category/fellowships/",
    );
    expect(out.links).toEqual([
      "https://example.com/contact",
      "https://example.com/post-1",
      "https://example.com/post-2",
      "https://example.com/",
      "https://example.com/blog/",
      "https://example.com/privacy",
    ]);
  });

  it("reads embedded JSON-LD, flattening @graph and skipping broken blocks", () => {
    const job = { "@context": "https://schema.org", "@type": "JobPosting", title: "Data Analyst", validThrough: "2027-02-15T23:59:00+01:00" };
    const graph = { "@graph": [{ "@type": "WebPage", name: "Page" }, { "@type": "Article", headline: "Big news" }] };
    const out = extract(
      page(
        `<main><p>${longText}</p></main>` +
          `<script type="application/ld+json">${JSON.stringify(job)}</script>` +
          `<script type="application/ld+json">${JSON.stringify(graph)}</script>` +
          `<script type="application/ld+json">{ not json</script>`,
      ),
      "https://example.com/",
    );
    expect(out.structured.map((s) => s["@type"])).toEqual(["JobPosting", "WebPage", "Article"]);
    expect(out.structured[0]).toMatchObject({ title: "Data Analyst", validThrough: "2027-02-15T23:59:00+01:00" });
    expect(out.markdown).not.toContain("Data Analyst");
  });

  it("caps hostile JSON-LD in depth, width and size", () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 50; i++) deep = { child: deep };
    const wide = { "@type": "Thing", list: Array.from({ length: 1000 }, (_, i) => i), text: "x".repeat(50_000), deep };
    const many = Array.from({ length: 200 }, (_, i) => ({ "@type": "Thing", n: i }));
    const out = extract(
      page(`<main><p>${longText}</p></main><script type="application/ld+json">${JSON.stringify([wide, ...many])}</script>`),
      "https://example.com/",
    );
    expect(out.structured.length).toBe(50);
    const first = out.structured[0] as { list: unknown[]; text: string };
    expect(first.list.length).toBe(25);
    expect(first.text.length).toBe(10_000);
    expect(JSON.stringify(first)).not.toContain("leaf");
  });

  it("links the heading of a card instead of wrapping the whole block in a link", () => {
    const card = (slug: string, name: string) =>
      `<li><a href="/foods/${slug}"><img src="https://cdn.example.com/${slug}.png" alt="${name}"><h3>${name}</h3><p>162 kcal per 100 g</p><p>P 7.8 g</p></a></li>`;
    const out = extract(page(`<main><h1>Foods</h1><p>${longText}</p><ul>${card("ampesi", "Ampesi")}${card("banku", "Banku")}</ul></main>`), "https://example.com/");
    expect(out.markdown).toContain("### [Ampesi](https://example.com/foods/ampesi)");
    expect(out.markdown).toContain("### [Banku](https://example.com/foods/banku)");
    expect(out.markdown).toContain("![Ampesi](https://cdn.example.com/ampesi.png)");
    expect(out.markdown).toContain("162 kcal per 100 g");
    // No dangling brackets from a link wrapped around blocks
    expect(out.markdown).not.toMatch(/^\s*(?:-\s+)?\[\s*$/m);
    expect(out.markdown).not.toContain("g](https://example.com/foods");
  });

  it("links the first text line of a block link without a heading", () => {
    const out = extract(page(`<main><p>${longText}</p><a href="/post"><div>Read the post</div><div>More text</div></a></main>`), "https://example.com/");
    expect(out.markdown).toContain("[Read the post](https://example.com/post)");
    expect(out.markdown).toContain("More text");
  });

  it("refuses absurdly deep nesting quickly instead of hanging", () => {
    const start = Date.now();
    expect(() => extract(`<main>${"<div>".repeat(1_000_000)}deep</main>`, "https://e.com/")).toThrow(ExtractError);
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it("handles deep but allowed nesting without a stack overflow", () => {
    const out = extract(`<main>${"<div><span>".repeat(450)}deep text${"</span></div>".repeat(450)}</main>`, "https://e.com/");
    expect(out.text).toContain("deep text");
  });

  it("does not count tags that close themselves", () => {
    const list = `<ul>${"<li>item".repeat(20_000)}</ul><table>${"<tr><td>x".repeat(5000)}</table><p>${"<br><img src=x>".repeat(5000)}`;
    expect(estimateDepth(list)).toBeLessThan(5);
  });

  it("stays fast on huge whitespace runs inside code and text", () => {
    const start = Date.now();
    const out = extract(
      `<main><pre>x${" ".repeat(500_000)}y</pre><p>a${"\t".repeat(200_000)}b</p><pre>${"\n".repeat(200_000)}z</pre></main>`,
      "https://e.com/",
    );
    expect(Date.now() - start).toBeLessThan(5000);
    expect(out.markdown).toContain("x");
    expect(out.markdown).toContain("z");
  });

  it("stays fast on long runs of Markdown special characters", () => {
    const start = Date.now();
    for (const ch of ["*", "_", "`", "#", "-", "[", "\\", ">", "|", "~"]) {
      extract(`<main><p>${ch.repeat(100_000)}</p><pre>${ch.repeat(100_000)}</pre></main>`, "https://e.com/");
    }
    expect(Date.now() - start).toBeLessThan(15_000);
  });
});
