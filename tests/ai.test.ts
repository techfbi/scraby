import type http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { AiError, createAiClient, keyFor, parseJsonReply, PROVIDERS } from "../src/ai.js";
import { startServer, type TestServer } from "./helpers/server.js";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => (_req: http.IncomingMessage, res: http.ServerResponse) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data ? (JSON.parse(data) as Record<string, unknown>) : {}));
  });

const reply = (content: string) => ({ choices: [{ message: { role: "assistant", content } }] });
const noSleep = async () => undefined;
const client = (baseUrl: string, extra: Partial<Parameters<typeof createAiClient>[0]> = {}) =>
  createAiClient({ provider: PROVIDERS.gemini!, apiKey: "test-key-123", baseUrl, sleep: noSleep, ...extra });

describe("keys", () => {
  it("reads only the SCRABY_ variable, never the vendor's own name", () => {
    const gemini = PROVIDERS.gemini!;
    expect(keyFor(gemini, { GEMINI_API_KEY: "shared", GOOGLE_API_KEY: "shared" })).toBeNull();
    expect(keyFor(gemini, { SCRABY_GEMINI_API_KEY: "  mine  ", GEMINI_API_KEY: "shared" })).toBe("mine");
    expect(keyFor(PROVIDERS.groq!, { GROQ_API_KEY: "shared" })).toBeNull();
    expect(keyFor(PROVIDERS.ollama!, {})).toBeNull();
    for (const p of Object.values(PROVIDERS)) if (p.keyEnv) expect(p.keyEnv).toMatch(/^SCRABY_/);
  });

  it("refuses to start without a key and names the variable to set", () => {
    expect(() => createAiClient({ provider: PROVIDERS.gemini!, apiKey: null })).toThrow(/SCRABY_GEMINI_API_KEY/);
    expect(() => createAiClient({ provider: PROVIDERS.ollama!, apiKey: null })).not.toThrow();
  });
});

describe("parseJsonReply", () => {
  it("reads JSON inside code fences or text", () => {
    expect(parseJsonReply('```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(parseJsonReply('Sure! {"a": "x"} hope that helps')).toEqual({ a: "x" });
  });
  it("rejects replies without a JSON object", () => {
    expect(() => parseJsonReply("no idea")).toThrow(AiError);
    expect(() => parseJsonReply("[1, 2]")).toThrow(AiError);
  });
});

describe("ai client", () => {
  it("sends the key as a bearer token, asks for JSON and parses the answer", async () => {
    let seen: { auth?: string; body?: Record<string, unknown> } = {};
    server = await startServer({
      "/chat/completions": async (req, res) => {
        seen = { auth: req.headers.authorization, body: await readBody(req) };
        json(200, reply('{"is_listing": true}'))(req, res);
      },
    });
    const out = await client(server.url).chatJson("m1", [{ role: "user", content: "hi" }]);
    expect(out).toEqual({ is_listing: true });
    expect(seen.auth).toBe("Bearer test-key-123");
    expect(seen.body).toMatchObject({ model: "m1", temperature: 0, response_format: { type: "json_object" } });
  });

  it("lists model ids", async () => {
    server = await startServer({ "/models": json(200, { data: [{ id: "models/gemini-x-flash" }, { id: "b" }, { id: 3 }] }) });
    expect(await client(server.url).listModels()).toEqual(["models/gemini-x-flash", "b"]);
  });

  it("waits and retries after a rate limit, honouring the provider's retry delay", async () => {
    let calls = 0;
    const waits: number[] = [];
    server = await startServer({
      "/chat/completions": (req, res) => {
        calls++;
        if (calls === 1) return json(429, [{ error: { message: "Quota exceeded", details: [{ retryDelay: "7s" }] } }])(req, res);
        json(200, reply('{"ok": true}'))(req, res);
      },
    });
    const c = client(server.url, { rpm: 600_000, sleep: async (ms) => void waits.push(ms) });
    expect(await c.chatJson("m", [])).toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(waits.some((w) => w >= 7000)).toBe(true);
  });

  it("gives up on a refused key at once, without leaking it", async () => {
    let calls = 0;
    server = await startServer({
      "/chat/completions": (req, res) => {
        calls++;
        json(401, { error: { message: "API key not valid" } })(req, res);
      },
    });
    const err = await client(server.url).chatJson("m", []).catch((e: unknown) => e as AiError);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).code).toBe("AUTH");
    expect((err as AiError).message).toContain("SCRABY_GEMINI_API_KEY");
    expect((err as AiError).message).not.toContain("test-key-123");
    expect(calls).toBe(1);
  });

  it("asks again without JSON mode when a model does not support it", async () => {
    const bodies: Record<string, unknown>[] = [];
    server = await startServer({
      "/chat/completions": async (req, res) => {
        const body = await readBody(req);
        bodies.push(body);
        if (body.response_format) return json(400, { error: { message: "response_format is not supported" } })(req, res);
        json(200, reply('{"ok": 1}'))(req, res);
      },
    });
    const c = client(server.url);
    expect(await c.chatJson("m", [])).toEqual({ ok: 1 });
    expect(await c.chatJson("m", [])).toEqual({ ok: 1 });
    // The second call skips JSON mode straight away
    expect(bodies.map((b) => Boolean(b.response_format))).toEqual([true, false, false]);
  });

  it("spaces requests out to stay under the requests-per-minute budget", async () => {
    server = await startServer({ "/chat/completions": json(200, reply("{}")) });
    const waits: number[] = [];
    const c = client(server.url, { rpm: 6, sleep: async (ms) => void waits.push(ms) });
    await Promise.all([c.chatJson("m", []), c.chatJson("m", []), c.chatJson("m", [])]);
    expect(waits.length).toBe(2);
    expect(Math.min(...waits)).toBeGreaterThan(9000);
  });

  it("stops when aborted", async () => {
    server = await startServer({ "/chat/completions": json(200, reply("{}")) });
    const controller = new AbortController();
    controller.abort();
    const c = createAiClient({ provider: PROVIDERS.gemini!, apiKey: "k", baseUrl: server.url, rpm: 1 });
    await c.chatJson("m", []); // first slot is free
    await expect(c.chatJson("m", [], controller.signal)).rejects.toMatchObject({ code: "ABORTED" });
  });
});

describe("preferred models", () => {
  it("picks a sensible default from what the key can use", () => {
    expect(PROVIDERS.gemini!.preferModel(["models/gemini-2.0-flash", "models/gemini-3-flash", "models/gemini-3-flash-lite", "models/gemini-3-pro", "models/embedding-001"])).toBe(
      "models/gemini-3-flash-lite",
    );
    expect(PROVIDERS.gemini!.preferModel(["models/gemini-2.0-flash", "models/gemini-3-flash", "models/gemini-3-pro"])).toBe("models/gemini-3-flash");
    // Real list seen from a free Gemini key in December 2026, where only flash-lite answered quickly
    expect(
      PROVIDERS.gemini!.preferModel([
        "models/gemini-2.5-flash",
        "models/gemini-3-flash-preview",
        "models/gemini-3.1-flash-lite",
        "models/gemini-3.5-flash",
        "models/gemini-3.5-flash-lite",
        "models/gemini-3.8-flash",
        "models/gemini-omni-1.2-flash",
        "models/gemini-3.1-flash-lite-preview",
        "models/nano-banana-pro-preview",
      ]),
    ).toBe("models/gemini-3.5-flash-lite");
    expect(PROVIDERS.groq!.preferModel(["whisper-large-v3", "llama-3.3-70b-versatile", "llama-guard-4"])).toBe("llama-3.3-70b-versatile");
    expect(PROVIDERS.openrouter!.preferModel(["a/paid", "meta/llama:free"])).toBe("meta/llama:free");
  });
});
