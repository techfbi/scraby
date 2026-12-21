import { describe, expect, it } from "vitest";
import type { AiClient, ChatMessage } from "../src/ai.js";
import { AiError } from "../src/ai.js";
import type { CrawledPage } from "../src/crawler.js";
import { buildPrompt, createFieldExtractor, dateFilterReason, freeValues, guessListing, normalizeDate, parseFieldSpecs, parseWrittenDate } from "../src/fields.js";

const page = (over: Partial<CrawledPage> = {}): CrawledPage => ({
  url: "https://jobs.example.com/data-analyst/",
  finalUrl: "https://jobs.example.com/data-analyst/",
  depth: 1,
  status: 200,
  title: "Data Analyst | Example Jobs",
  description: "Meta description",
  lang: "en",
  canonical: null,
  markdown: "# Data Analyst\n\nDeadline: February 15, 2027.\n\nEligibility: open to Africans aged 18 to 35.",
  wordCount: 20,
  links: [],
  chunks: [],
  structured: [],
  rendered: false,
  fetchedAt: "2026-12-17T00:00:00.000Z",
  ...over,
});

const fakeAi = (answer: Record<string, unknown> | Error) => {
  const calls: ChatMessage[][] = [];
  const client: AiClient = {
    listModels: async () => [],
    chatJson: async (_model, messages) => {
      calls.push(messages);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { client, calls };
};

const FIELDS = parseFieldSpecs("Job title\nDate posted\nDescription\nLink\nClosing date");

describe("parseFieldSpecs", () => {
  it("reads one field per line or comma, with kinds, dates and hints", () => {
    expect(FIELDS.map((f) => [f.key, f.kind, f.isDate])).toEqual([
      ["job_title", "title", false],
      ["date_posted", "posted", true],
      ["description", "description", false],
      ["link", "link", false],
      ["closing_date", "closing", true],
    ]);
    const more = parseFieldSpecs("- Salary: in USD per year, 2. Application link, Host organization, Salary");
    expect(more.map((f) => f.key)).toEqual(["salary", "application_link", "host_organization", "salary_2"]);
    expect(more[0]).toMatchObject({ label: "Salary", hint: "in USD per year", kind: "text" });
    expect(more[1]?.kind).toBe("text");
    expect(more[2]?.kind).toBe("organization");
  });

  it("caps the number and length of fields", () => {
    expect(parseFieldSpecs(Array.from({ length: 50 }, (_, i) => `f${i}`).join("\n")).length).toBe(20);
    expect(parseFieldSpecs("x".repeat(500))[0]?.label.length).toBe(80);
  });
});

describe("free values", () => {
  it("fills fields from a JobPosting without any AI", () => {
    const p = page({
      structured: [
        { "@type": "WebPage", name: "Page" },
        {
          "@type": "JobPosting",
          title: "Data Analyst",
          datePosted: "2026-12-01T09:00:00+01:00",
          validThrough: "2027-02-15T23:59:00+01:00",
          description: "<p>Analyse <b>data</b>.</p>",
          hiringOrganization: { "@type": "Organization", name: "Acme" },
          jobLocation: { "@type": "Place", address: { addressLocality: "Lagos", addressCountry: "NG" } },
        },
      ],
    });
    const fields = parseFieldSpecs("Job title, Date posted, Closing date, Description, Link, Company, Location");
    const { values, sources } = freeValues(fields, p);
    expect(values).toEqual({
      job_title: "Data Analyst",
      date_posted: "2026-12-01",
      closing_date: "2027-02-15",
      description: "Analyse data .",
      link: "https://jobs.example.com/data-analyst/",
      company: "Acme",
      location: "Lagos, NG",
    });
    expect(sources.link).toBe("page");
    expect(sources.job_title).toBe("structured");
  });

  it("decodes HTML entities in embedded data", () => {
    const { values } = freeValues(
      parseFieldSpecs("Title, Description"),
      page({ structured: [{ "@type": "Article", headline: "Women&#8217;s Fellowship &amp; Prize", description: "Open to all at&hellip; &#x1F680; &bogus; &#99999999;" }] }),
    );
    expect(values).toEqual({ title: "Women’s Fellowship & Prize", description: "Open to all at… 🚀 &bogus; &#99999999;" });
  });

  it("uses an Article headline and publish date", () => {
    const { values } = freeValues(FIELDS, page({ structured: [{ "@type": "Article", headline: "DW Akademie IMS 2027", datePublished: "2026-12-10T08:00:00+00:00" }] }));
    // The closing date is not in the embedded data, but the page text says "Deadline: February 15, 2027"
    expect(values).toMatchObject({ job_title: "DW Akademie IMS 2027", date_posted: "2026-12-10", closing_date: "2027-02-15" });
  });

  it("normalizes ISO dates and keeps other text", () => {
    expect(normalizeDate("2027-02-15T23:59:00Z")).toBe("2027-02-15");
    expect(normalizeDate("2027-02")).toBe("2027-02");
    expect(normalizeDate("Rolling")).toBe("Rolling");
  });
});

describe("dates written in words", () => {
  it("reads the common ways sites write a date", () => {
    expect(parseWrittenDate("January 4th, 2027 Applications are now open")).toBe("2027-01-04");
    expect(parseWrittenDate("15 February 2027, 23:59 SAST")).toBe("2027-02-15");
    expect(parseWrittenDate("Feb. 1, 2027")).toBe("2027-02-01");
    expect(parseWrittenDate("Friday, 12th of March 2027")).toBe("2027-03-12");
    expect(parseWrittenDate("2027-01-04T10:00")).toBe("2027-01-04");
    expect(parseWrittenDate("March 2027")).toBe("2027-03");
  });
  it("leaves ambiguous or impossible dates alone", () => {
    expect(parseWrittenDate("04/01/2027")).toBeNull();
    expect(parseWrittenDate("February 45, 2027")).toBeNull();
    expect(parseWrittenDate("Apply soon. Deadline January 4, 2027")).toBeNull();
  });

  it("fills a closing date from a Deadline line for free", () => {
    const fields = parseFieldSpecs("Closing date, Date posted");
    expect(freeValues(fields, page()).values).toEqual({ closing_date: "2027-02-15", date_posted: null });
    const fromDescription = page({ markdown: "# Post", description: "Application Deadline: January 4th, 2027 Applications are now open for..." });
    expect(freeValues(fields, fromDescription)).toMatchObject({ values: { closing_date: "2027-01-04" }, sources: { closing_date: "page" } });
    expect(freeValues(fields, page({ markdown: "**Deadline:** Rolling basis" })).values.closing_date).toBe("Rolling");
    expect(freeValues(fields, page({ markdown: "No dates here at all." })).values.closing_date).toBeNull();
  });

  it("cuts a leading deadline label from the description, which has its own field", () => {
    const fields = parseFieldSpecs("Description, Closing date");
    const withDeadline = (d: string) => page({ markdown: "# x", structured: [{ "@type": "Article", description: d }] });
    expect(freeValues(fields, withDeadline("Application Deadline: February 1st, 2027 Applications are now open for the 2027 programme.")).values).toEqual({
      description: "Applications are now open for the 2027 programme.",
      closing_date: "2027-02-01",
    });
    expect(freeValues(fields, withDeadline("Application Deadline: 15 February 2027, 23:59 SAST Applications are open.")).values.description).toBe("Applications are open.");
    expect(freeValues(fields, withDeadline("A fellowship for young leaders.")).values.description).toBe("A fellowship for young leaders.");
  });

  it("prefers the embedded date over the page text", () => {
    const fields = parseFieldSpecs("Closing date");
    expect(freeValues(fields, page({ structured: [{ "@type": "JobPosting", validThrough: "2027-03-01" }] })).values.closing_date).toBe("2027-03-01");
  });
});

describe("guessListing", () => {
  it("uses schema.org types first, then the address", () => {
    expect(guessListing(page({ structured: [{ "@type": "BlogPosting" }] }))).toBe(true);
    expect(guessListing(page({ structured: [{ "@type": ["CollectionPage", "WebPage"] }] }))).toBe(false);
    expect(guessListing(page({ structured: [{ "@type": "WebPage" }, { "@type": "Organization" }] }))).toBe(false);
    expect(guessListing(page({ finalUrl: "https://jobs.example.com/blog/" }))).toBe(false);
    expect(guessListing(page({ finalUrl: "https://jobs.example.com/" }))).toBe(false);
    expect(guessListing(page({ finalUrl: "https://jobs.example.com/category/scholarships/" }))).toBe(false);
    expect(guessListing(page())).toBeNull();
  });
});

describe("createFieldExtractor", () => {
  it("asks the AI only for fields the page did not provide, and marks where each came from", async () => {
    const ai = fakeAi({ is_listing: true, fields: { closing_date: "15 February 2027", description: "A two-year media master's programme." } });
    const extract = createFieldExtractor({ fields: FIELDS, ai: { client: ai.client, model: "m", maxPageChars: 5000 } });
    const result = await extract(
      page({ markdown: "# Data Analyst\n\nApply before the window closes.", structured: [{ "@type": "Article", headline: "Data Analyst", datePublished: "2026-12-01" }] }),
    );

    const asked = ai.calls[0]?.[1]?.content ?? "";
    expect(asked).toContain('"closing_date"');
    expect(asked).toContain('"description"');
    expect(asked).not.toContain('"job_title"');
    expect(result.values).toMatchObject({ job_title: "Data Analyst", closing_date: "15 February 2027", link: "https://jobs.example.com/data-analyst/" });
    expect(result.sources).toMatchObject({ job_title: "structured", date_posted: "structured", closing_date: "ai", link: "page" });
    expect(result.listing).toBe(true);
  });

  it("does not call the AI when everything is on the page", async () => {
    const ai = fakeAi({});
    const extract = createFieldExtractor({ fields: parseFieldSpecs("Title, Link"), ai: { client: ai.client, model: "m", maxPageChars: 5000 } });
    await extract(page({ structured: [{ "@type": "JobPosting", title: "X" }] }));
    expect(ai.calls.length).toBe(0);
  });

  it("skips list and home pages without spending an AI call", async () => {
    const ai = fakeAi({});
    const extract = createFieldExtractor({ fields: FIELDS, ai: { client: ai.client, model: "m", maxPageChars: 5000 } });
    const result = await extract(page({ structured: [{ "@type": "CollectionPage" }] }));
    expect(result.skipped).toMatch(/Not a single listing/);
    expect(ai.calls.length).toBe(0);
  });

  it("skips pages the AI judges are not listings, unless told to keep everything", async () => {
    const ai = fakeAi({ is_listing: false, fields: { closing_date: null } });
    const strict = createFieldExtractor({ fields: FIELDS, ai: { client: ai.client, model: "m", maxPageChars: 5000 } });
    expect((await strict(page())).skipped).toMatch(/AI/);
    const all = createFieldExtractor({ fields: FIELDS, onlyListings: false, ai: { client: ai.client, model: "m", maxPageChars: 5000 } });
    expect((await all(page())).skipped).toBeUndefined();
  });

  it("cleans AI values: placeholders become null, dates become YYYY-MM-DD", async () => {
    const ai = fakeAi({ is_listing: true, fields: { job_title: "  Data   Analyst ", date_posted: "2026-12-01T10:00:00Z", description: "Not specified", closing_date: "N/A" } });
    const extract = createFieldExtractor({ fields: FIELDS, ai: { client: ai.client, model: "m", maxPageChars: 5000 } });
    const { values, sources } = await extract(page({ markdown: "# Data Analyst\n\nNo dates on this page." }));
    expect(values).toMatchObject({ job_title: "Data Analyst", date_posted: "2026-12-01", description: null, closing_date: null });
    expect(sources.description).toBeNull();
  });

  it("keeps free values and reports the error when the AI fails", async () => {
    const ai = fakeAi(new AiError("RATE_LIMITED", "Google Gemini rate limit reached"));
    const extract = createFieldExtractor({ fields: FIELDS, ai: { client: ai.client, model: "m", maxPageChars: 5000 } });
    const result = await extract(page({ structured: [{ "@type": "Article", headline: "Kept" }] }));
    expect(result.error).toMatch(/rate limit/);
    expect(result.values.job_title).toBe("Kept");
  });

  it("works with no AI at all", async () => {
    const extract = createFieldExtractor({ fields: FIELDS });
    const result = await extract(page({ structured: [{ "@type": "Article", headline: "Free" }] }));
    expect(result.values).toMatchObject({ job_title: "Free", closing_date: "2027-02-15" });
    expect(result.sources).toMatchObject({ job_title: "structured", closing_date: "page" });
    expect(result.error).toBeUndefined();
  });
});

describe("date filters", () => {
  const F = parseFieldSpecs("Title, Date posted, Closing date");
  const vals = (posted: string | null, closing: string | null) => ({ title: "x", date_posted: posted, closing_date: closing });
  const TODAY = "2026-12-21";

  it("drops closed listings when only open ones are wanted", () => {
    expect(dateFilterReason(F, vals(null, "2026-12-20"), { openOnly: true }, TODAY)).toBe("Closed on 2026-12-20");
    expect(dateFilterReason(F, vals(null, "2026-12-21"), { openOnly: true }, TODAY)).toBeNull();
    // A month-only deadline stays open until the month ends
    expect(dateFilterReason(F, vals(null, "2026-12"), { openOnly: true }, TODAY)).toBeNull();
    expect(dateFilterReason(F, vals(null, "2026-11"), { openOnly: true }, TODAY)).toBe("Closed on 2026-11");
    expect(dateFilterReason(F, vals(null, "2013-05-01"), {}, TODAY)).toBeNull();
  });

  it("keeps listings whose dates are unknown or not dates", () => {
    expect(dateFilterReason(F, vals(null, null), { openOnly: true, postedFrom: "2026-01-01" }, TODAY)).toBeNull();
    expect(dateFilterReason(F, vals("sometime", "Rolling"), { openOnly: true, postedFrom: "2026-01-01" }, TODAY)).toBeNull();
  });

  it("applies posted and closing ranges", () => {
    const f = { postedFrom: "2026-12-01", postedTo: "2026-12-31", closingFrom: "2027-01-01", closingTo: "2027-03-31" };
    expect(dateFilterReason(F, vals("2013-04-02", "2027-02-01"), f, TODAY)).toBe("Posted 2013-04-02, before 2026-12-01");
    expect(dateFilterReason(F, vals("2027-01-02", "2027-02-01"), f, TODAY)).toBe("Posted 2027-01-02, after 2026-12-31");
    expect(dateFilterReason(F, vals("2026-12-10", "2026-12-30"), f, TODAY)).toBe("Closes 2026-12-30, before 2027-01-01");
    expect(dateFilterReason(F, vals("2026-12-10", "2027-04-01"), f, TODAY)).toBe("Closes 2027-04-01, after 2027-03-31");
    expect(dateFilterReason(F, vals("2026-12-10", "2027-02-01"), f, TODAY)).toBeNull();
  });

  it("decides from free dates without spending an AI call", async () => {
    const ai = fakeAi({ is_listing: true, fields: {} });
    const extract = createFieldExtractor({
      fields: parseFieldSpecs("Title, Closing date, Eligibility"),
      ai: { client: ai.client, model: "m", maxPageChars: 5000 },
      dates: { openOnly: true },
      today: () => "2027-03-01",
    });
    // The default page says "Deadline: February 15, 2027"
    const result = await extract(page({ structured: [{ "@type": "Article", headline: "Old" }] }));
    expect(result).toMatchObject({ skipped: "Closed on 2027-02-15", outOfDateRange: true });
    expect(ai.calls.length).toBe(0);
  });

  it("checks again after the AI filled a missing date", async () => {
    const ai = fakeAi({ is_listing: true, fields: { date_posted: "2013-06-01" } });
    const extract = createFieldExtractor({
      fields: parseFieldSpecs("Title, Date posted"),
      ai: { client: ai.client, model: "m", maxPageChars: 5000 },
      dates: { postedFrom: "2026-01-01" },
    });
    const result = await extract(page({ markdown: "# Old post", structured: [{ "@type": "Article", headline: "Old" }] }));
    expect(result).toMatchObject({ skipped: "Posted 2013-06-01, before 2026-01-01", outOfDateRange: true });
  });
});

describe("buildPrompt", () => {
  it("marks the page as untrusted data and cuts long pages", () => {
    const [system, user] = buildPrompt(FIELDS, page({ markdown: "x".repeat(10_000) }), 1000, "Only Nigerian opportunities") as [ChatMessage, ChatMessage];
    expect(system.content).toMatch(/untrusted/);
    expect(user.content).toContain("<<<PAGE");
    expect(user.content).toContain("[page cut here]");
    expect(user.content).toContain("Only Nigerian opportunities");
    expect(user.content.length).toBeLessThan(4000);
  });
});
