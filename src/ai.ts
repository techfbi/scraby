/**
 * A small client for AI models behind an OpenAI-compatible chat API, which
 * Google Gemini, Groq, OpenRouter and a local Ollama all offer.
 *
 * API keys come only from SCRABY_-prefixed environment variables, so a key
 * set for scraby is never picked up by other tools and vice versa. Keys are
 * never put in error messages or sent anywhere but the provider.
 */

export interface AiProvider {
  id: string;
  label: string;
  baseUrl: string;
  /** The only environment variable the key is read from; null when no key is needed */
  keyEnv: string | null;
  /** Requests per minute scraby allows itself, below the free tier limits */
  defaultRpm: number;
  /** Most page text sent per request, in characters, to stay inside token limits */
  maxPageChars: number;
  /** Where to get a key */
  keyUrl: string | null;
  /** Picks a good default from the models the key can use */
  preferModel: (ids: string[]) => string | undefined;
}

const byVersionDesc = (a: string, b: string): number => b.localeCompare(a, undefined, { numeric: true });

const pick = (ids: string[], include: RegExp, exclude: RegExp): string | undefined =>
  ids.filter((id) => include.test(id) && !exclude.test(id)).sort(byVersionDesc)[0];

export const PROVIDERS: Record<string, AiProvider> = {
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyEnv: "SCRABY_GEMINI_API_KEY",
    defaultRpm: 8,
    maxPageChars: 30_000,
    keyUrl: "https://aistudio.google.com",
    // Flash-lite first: on the free tier the full flash models are often
    // overloaded or out of quota, while flash-lite answers in seconds and is
    // what Google recommends to new users. Never omni, image, audio or preview.
    preferModel: (ids) =>
      pick(ids, /(^|\/)gemini-\d+(\.\d+)?-flash-lite$/i, /$^/) ??
      pick(ids, /(^|\/)gemini-flash-lite-latest$/i, /$^/) ??
      pick(ids, /(^|\/)gemini-\d+(\.\d+)?-flash$/i, /$^/) ??
      pick(ids, /gemini.*flash/i, /(lite|image|tts|audio|live|embed|omni|banana|preview|exp|customtools)/i) ??
      pick(ids, /gemini/i, /(image|tts|audio|live|embed|omni|banana)/i),
  },
  groq: {
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    keyEnv: "SCRABY_GROQ_API_KEY",
    defaultRpm: 20,
    maxPageChars: 12_000,
    keyUrl: "https://console.groq.com/keys",
    preferModel: (ids) =>
      pick(ids, /llama-3\.3-70b/i, /(guard|preview)/i) ??
      pick(ids, /gpt-oss-120b/i, /guard/i) ??
      pick(ids, /(llama|qwen|gpt-oss|gemma)/i, /(guard|whisper|tts|vision|distil)/i),
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter (free models)",
    baseUrl: "https://openrouter.ai/api/v1",
    keyEnv: "SCRABY_OPENROUTER_API_KEY",
    defaultRpm: 15,
    maxPageChars: 20_000,
    keyUrl: "https://openrouter.ai/keys",
    preferModel: (ids) => pick(ids, /:free$/i, /(vision|image)/i) ?? ids[0],
  },
  ollama: {
    id: "ollama",
    label: "Ollama (on this computer)",
    baseUrl: "http://127.0.0.1:11434/v1",
    keyEnv: null,
    defaultRpm: 60,
    maxPageChars: 12_000,
    keyUrl: null,
    preferModel: (ids) => ids[0],
  },
};

/** Reads the key for a provider. Only the SCRABY_ variable is ever read. */
export const keyFor = (provider: AiProvider, env: NodeJS.ProcessEnv): string | null => {
  if (!provider.keyEnv) return null;
  const value = env[provider.keyEnv]?.trim();
  return value ? value : null;
};

export type AiErrorCode = "NO_KEY" | "AUTH" | "RATE_LIMITED" | "HTTP" | "NETWORK" | "TIMEOUT" | "BAD_RESPONSE" | "ABORTED";

export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "AiError";
  }
}

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export interface AiClientOptions {
  provider: AiProvider;
  apiKey: string | null;
  /** Requests per minute; defaults to the provider's safe value */
  rpm?: number;
  /** Per request time limit. Default 90 s. */
  timeoutMs?: number;
  /** Attempts on 429 and 5xx before giving up. Default 4. */
  attempts?: number;
  /** Test hooks */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface AiClient {
  listModels: (signal?: AbortSignal) => Promise<string[]>;
  /** Sends a chat and parses the reply as a JSON object */
  chatJson: (model: string, messages: ChatMessage[], signal?: AbortSignal) => Promise<Record<string, unknown>>;
}

const MAX_RESPONSE_CHARS = 2 * 1024 * 1024;
const MAX_WAIT_MS = 90_000;

const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AiError("ABORTED", "Stopped"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new AiError("ABORTED", "Stopped"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** Wait the provider asks for: Retry-After header, or Gemini's "retryDelay": "37s" in the body */
const retryDelayOf = (headers: Headers, body: string): number | undefined => {
  const header = headers.get("retry-after");
  if (header && /^\d+(\.\d+)?$/.test(header.trim())) return Math.ceil(Number(header) * 1000);
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  return m ? Math.ceil(Number(m[1]) * 1000) : undefined;
};

/** A short, key-free explanation from a provider error body */
const errorDetail = (body: string): string => {
  try {
    const parsed = JSON.parse(body) as unknown;
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const err = (first as { error?: { message?: unknown } | string })?.error;
    const message = typeof err === "string" ? err : err?.message;
    if (typeof message === "string") return message.replace(/\s+/g, " ").slice(0, 600);
  } catch {
    // not JSON
  }
  return body.replace(/\s+/g, " ").slice(0, 200);
};

/** Pulls the JSON object out of a model reply, tolerating code fences and text around it */
export const parseJsonReply = (content: string): Record<string, unknown> => {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) throw new AiError("BAD_RESPONSE", "The model did not reply with JSON");
  try {
    const value = JSON.parse(content.slice(start, end + 1)) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return value as Record<string, unknown>;
  } catch {
    throw new AiError("BAD_RESPONSE", "The model replied with JSON that could not be read");
  }
};

export const createAiClient = (options: AiClientOptions): AiClient => {
  const { provider } = options;
  const base = (options.baseUrl ?? provider.baseUrl).replace(/\/+$/, "");
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? abortableSleep;
  const timeoutMs = options.timeoutMs ?? 90_000;
  const attempts = options.attempts ?? 4;
  const interval = 60_000 / Math.max(1, options.rpm ?? provider.defaultRpm);
  let nextSlot = 0;
  // Providers that reject response_format are remembered, so later calls skip it
  let jsonMode = true;

  if (provider.keyEnv && !options.apiKey) {
    throw new AiError("NO_KEY", `No API key for ${provider.label}. Set ${provider.keyEnv} and restart scraby.`);
  }

  /** Reserves the next request slot, so calls stay under the requests-per-minute budget */
  const pace = async (signal?: AbortSignal): Promise<void> => {
    const now = Date.now();
    const slot = Math.max(now, nextSlot);
    nextSlot = slot + interval;
    if (slot > now) await sleep(slot - now, signal);
  };

  const send = async (path: string, init: { method: string; body?: unknown }, signal?: AbortSignal): Promise<unknown> => {
    let lastError: AiError | null = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      await pace(signal);
      const timeout = AbortSignal.timeout(timeoutMs);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await doFetch(`${base}${path}`, {
          method: init.method,
          headers: {
            "content-type": "application/json",
            ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal: combined,
        });
      } catch (err) {
        if (signal?.aborted) throw new AiError("ABORTED", "Stopped");
        if (timeout.aborted) lastError = new AiError("TIMEOUT", `${provider.label} took too long to answer`);
        else lastError = new AiError("NETWORK", `Could not reach ${provider.label}: ${(err as Error)?.message ?? err}`);
        if (attempt < attempts - 1) await sleep(2000 * 2 ** attempt, signal);
        continue;
      }

      const text = (await res.text()).slice(0, MAX_RESPONSE_CHARS);
      if (res.ok) {
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new AiError("BAD_RESPONSE", `${provider.label} sent a reply that is not JSON`);
        }
      }
      if (res.status === 401 || res.status === 403) {
        throw new AiError("AUTH", `${provider.label} refused the API key (HTTP ${res.status}). Check ${provider.keyEnv ?? "the key"}.`);
      }
      if (res.status === 400 && init.body && jsonMode && /response_format|json_object|response_mime_type/i.test(text)) {
        // This model does not support JSON mode; ask again without it
        jsonMode = false;
        const { response_format: _dropped, ...rest } = init.body as Record<string, unknown>;
        init = { ...init, body: rest };
        attempt--;
        continue;
      }
      const retryable = res.status === 429 || res.status >= 500;
      const wait = retryDelayOf(res.headers, text);
      lastError =
        res.status === 429
          ? new AiError("RATE_LIMITED", `${provider.label} rate limit reached: ${errorDetail(text)}`, wait)
          : new AiError("HTTP", `${provider.label} answered HTTP ${res.status}: ${errorDetail(text)}`);
      if (!retryable || attempt === attempts - 1) break;
      if (wait !== undefined && wait > MAX_WAIT_MS) break;
      await sleep(Math.max(wait ?? 0, 3000 * 2 ** attempt), signal);
    }
    throw lastError ?? new AiError("NETWORK", `Could not reach ${provider.label}`);
  };

  return {
    listModels: async (signal) => {
      const data = (await send("/models", { method: "GET" }, signal)) as { data?: { id?: unknown }[] };
      const ids = (data?.data ?? []).map((m) => m?.id).filter((id): id is string => typeof id === "string");
      return [...new Set(ids)];
    },
    chatJson: async (model, messages, signal) => {
      const body: Record<string, unknown> = { model, messages, temperature: 0 };
      if (jsonMode) body.response_format = { type: "json_object" };
      const data = (await send("/chat/completions", { method: "POST", body }, signal)) as {
        choices?: { message?: { content?: unknown } }[];
      };
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== "string") throw new AiError("BAD_RESPONSE", `${provider.label} sent no answer`);
      return parseJsonReply(content);
    },
  };
};
