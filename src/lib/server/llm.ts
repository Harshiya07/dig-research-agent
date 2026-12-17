import { ApiError, GoogleGenAI, ThinkingLevel, type Content, type GenerateContentConfig, type Part } from "@google/genai";

export { ThinkingLevel };
import type { StreamEvent, Usage } from "@/lib/types";

/**
 * Free Gemini models. Measured on a free key (Dec 2026): the Flash-Lite models
 * answer in 1-3 s, while the larger Flash models sat in a slow queue for 30 s+,
 * so only Flash-Lite is used. Each model has its own free-tier quota; when one
 * is rate limited, busy or too slow, the next one is tried.
 *  - SMART: planning, writing and fact-checking.
 *  - FAST: the parallel researchers and chat start on the other model, so the
 *    agents spread their requests across both quotas.
 */
export const SMART_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
export const FAST_MODELS = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"];
/** Give up on a model if it has not started answering within this time. */
const FIRST_RESPONSE_TIMEOUT_MS = 30_000;
export type ModelTier = "smart" | "fast";

export type Emit = (e: StreamEvent) => void;

export type Keys = { gemini: string; tavily: string };

/** Keys come from request headers (bring-your-own-key) or the server environment. */
export function resolveKeys(req: Request): Partial<Keys> {
  return {
    gemini: req.headers.get("x-gemini-key")?.trim() || process.env.GEMINI_API_KEY || undefined,
    tavily: req.headers.get("x-tavily-key")?.trim() || process.env.TAVILY_API_KEY || undefined,
  };
}

export function missingKeys(keys: Partial<Keys>, needTavily: boolean): Response | null {
  const missing = [!keys.gemini && "Gemini", needTavily && !keys.tavily && "Tavily"].filter(Boolean);
  if (!missing.length) return null;
  return Response.json(
    { error: `Missing ${missing.join(" and ")} API key${missing.length > 1 ? "s" : ""}. Add ${missing.length > 1 ? "them" : "it"} in Settings (both are free).` },
    { status: 401 },
  );
}

export function emptyUsage(): Usage {
  return { input: 0, output: 0, searches: 0, fetches: 0 };
}

export class UserFacingError extends Error {}

/** Turn any thrown error into a short message that is safe to show users. */
export function errorMessage(err: unknown): string {
  if (err instanceof UserFacingError) return err.message;
  if (err instanceof SlowModelError) return "The free Gemini models are too slow right now. Try again in a minute.";
  if (err instanceof ApiError) {
    if (err.status === 400 && /api key/i.test(err.message)) return "Invalid Gemini API key.";
    if (err.status === 403) return "This Gemini API key is not allowed to use this model.";
    if (err.status === 429) return "Gemini free quota used up for now. Wait a minute (or until tomorrow) and try again.";
    if (err.status >= 500) return "Gemini is overloaded right now. Try again in a moment.";
    return `Gemini error ${err.status}: ${err.message.slice(0, 200)}`;
  }
  if (err instanceof Error && err.name === "AbortError") return "Stopped.";
  if (err instanceof Error) return err.message;
  return "Something went wrong.";
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * Wrap an async job in a streaming HTTP response. Every event the job emits is
 * written as one line of JSON (NDJSON), so the browser can show progress live.
 */
export function ndjsonResponse(job: (emit: Emit) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit: Emit = (e) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {
          // The browser disconnected; nothing left to send to.
        }
      };
      try {
        await job(emit);
      } catch (err) {
        emit({ type: "error", message: errorMessage(err) });
      } finally {
        try {
          controller.close();
        } catch {}
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

function isRetryable(err: unknown): boolean {
  if (err instanceof SlowModelError) return true;
  return err instanceof ApiError && (err.status === 429 || err.status === 404 || err.status === 500 || err.status === 503);
}

class SlowModelError extends Error {}

/**
 * An abort signal that fires if the user stops the run, or if the model has not
 * started answering in time. Call `started()` once the first data arrives.
 */
function firstResponseDeadline(user?: AbortSignal, ms = FIRST_RESPONSE_TIMEOUT_MS) {
  const timer = new AbortController();
  const id = setTimeout(() => timer.abort(new SlowModelError("timeout")), ms);
  const signal = user ? AbortSignal.any([user, timer.signal]) : timer.signal;
  return {
    signal,
    started: () => clearTimeout(id),
    /** Rethrow as SlowModelError when the deadline (not the user) aborted the call. */
    explain: (err: unknown) => (timer.signal.aborted && !user?.aborted ? new SlowModelError("slow") : err),
  };
}

/**
 * The SDK's own retries are turned off (they can wait up to a minute per try on
 * a rate limit). Instead, the app switches to the next free model at once.
 */
/** One line per model call in the server log: which model, outcome and time. */
function logCall(kind: string, model: string, started: number, outcome: string) {
  console.info(`[gemini] ${kind} ${model} ${outcome} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

function client(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 1 } } });
}

/** Every model in the list, then (if all were busy) every model once more after a short pause. */
function attempts(tier: ModelTier = "smart"): string[] {
  const list = tier === "fast" ? FAST_MODELS : SMART_MODELS;
  return [...list, ...list];
}
const PAUSE_BEFORE_SECOND_PASS_MS = 12_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Stopped", "AbortError"));
    });
  });
}

function addTokens(usage: Usage, meta: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } | undefined) {
  if (!meta) return;
  usage.input += meta.promptTokenCount ?? 0;
  usage.output += (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0);
}

/**
 * One streaming Gemini call. Text is forwarded as `text` events (if streamText)
 * and thought summaries as `thinking` events. Falls back to the next free model
 * if a model is rate limited before it has produced any output.
 * Returns the text and any function calls the model made.
 */
export async function streamGemini(opts: {
  apiKey: string;
  system: string;
  contents: Content[];
  config?: GenerateContentConfig;
  emit: Emit;
  usage: Usage;
  streamText?: boolean;
  signal?: AbortSignal;
  tier?: ModelTier;
  thinking?: ThinkingLevel;
}): Promise<{ text: string; parts: Part[]; model: string }> {
  const ai = client(opts.apiKey);
  let lastError: unknown;

  const list = attempts(opts.tier);
  for (const [i, model] of list.entries()) {
    if (i === list.length / 2) {
      opts.emit({ type: "status", text: "All free models are busy, waiting a few seconds" });
      await sleep(PAUSE_BEFORE_SECOND_PASS_MS, opts.signal);
    }
    let text = "";
    const parts: Part[] = [];
    const started = Date.now();
    const deadline = firstResponseDeadline(opts.signal);
    try {
      const stream = await ai.models.generateContentStream({
        model,
        contents: opts.contents,
        config: {
          systemInstruction: opts.system,
          thinkingConfig: { includeThoughts: true, ...(opts.thinking ? { thinkingLevel: opts.thinking } : {}) },
          abortSignal: deadline.signal,
          ...opts.config,
        },
      });
      let lastMeta;
      for await (const chunk of stream) {
        deadline.started();
        lastMeta = chunk.usageMetadata ?? lastMeta;
        for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
          if (part.thought && part.text) {
            opts.emit({ type: "thinking", text: part.text });
          } else if (part.text) {
            text += part.text;
            if (opts.streamText) opts.emit({ type: "text", text: part.text });
            parts.push({ text: part.text });
          } else if (part.functionCall) {
            parts.push(part);
          }
        }
        const reason = chunk.candidates?.[0]?.finishReason;
        if (reason === "SAFETY" || reason === "PROHIBITED_CONTENT") {
          throw new UserFacingError("Gemini declined this request. Try rephrasing it.");
        }
      }
      addTokens(opts.usage, lastMeta);
      logCall("stream", model, started, "ok");
      return { text: text.trim(), parts, model };
    } catch (caught) {
      deadline.started();
      const err = deadline.explain(caught);
      lastError = err;
      logCall("stream", model, started, err instanceof ApiError ? `error ${err.status}` : "error");
      // Only fall back if nothing has streamed yet, so text is never duplicated.
      if (isRetryable(err) && !text) {
        opts.emit({ type: "status", text: `${model} is busy, slow or out of free quota, switching model` });
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

/** One non-streaming Gemini call that must return JSON matching `schema`. */
export async function jsonGemini<T>(opts: {
  apiKey: string;
  system: string;
  prompt: string;
  schema: unknown;
  parse: (data: unknown) => T;
  usage: Usage;
  signal?: AbortSignal;
  thinking?: ThinkingLevel;
  /** How long to wait for the whole answer (non-streaming). */
  timeoutMs?: number;
}): Promise<T> {
  const ai = client(opts.apiKey);
  let lastError: unknown;
  const list = attempts("smart");
  for (const [i, model] of list.entries()) {
    if (i === list.length / 2) await sleep(PAUSE_BEFORE_SECOND_PASS_MS, opts.signal);
    const started = Date.now();
    const deadline = firstResponseDeadline(opts.signal, opts.timeoutMs);
    try {
      const response = await ai.models.generateContent({
        model,
        contents: opts.prompt,
        config: {
          systemInstruction: opts.system,
          ...(opts.thinking ? { thinkingConfig: { thinkingLevel: opts.thinking } } : {}),
          responseMimeType: "application/json",
          responseJsonSchema: opts.schema,
          abortSignal: deadline.signal,
        },
      });
      addTokens(opts.usage, response.usageMetadata);
      const raw = response.text;
      if (!raw) throw new UserFacingError("The model returned an empty answer. Try again.");
      deadline.started();
      logCall("json", model, started, "ok");
      return opts.parse(JSON.parse(raw));
    } catch (caught) {
      deadline.started();
      const err = deadline.explain(caught);
      lastError = err;
      logCall("json", model, started, err instanceof ApiError ? `error ${err.status}` : "error");
      if (isRetryable(err)) continue;
      throw err;
    }
  }
  throw lastError;
}
