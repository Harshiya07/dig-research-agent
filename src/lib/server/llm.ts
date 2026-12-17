import { ApiError, GoogleGenAI, type Content, type GenerateContentConfig, type Part } from "@google/genai";
import type { StreamEvent, Usage } from "@/lib/types";

/**
 * Free Gemini models, best first. Each model has its own free-tier quota, so
 * when one is rate limited (HTTP 429) the next one is tried.
 */
export const MODELS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];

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
  return err instanceof ApiError && (err.status === 429 || err.status === 404 || err.status === 503);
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
}): Promise<{ text: string; parts: Part[]; model: string }> {
  const ai = new GoogleGenAI({ apiKey: opts.apiKey });
  let lastError: unknown;

  for (const model of MODELS) {
    let text = "";
    const parts: Part[] = [];
    try {
      const stream = await ai.models.generateContentStream({
        model,
        contents: opts.contents,
        config: {
          systemInstruction: opts.system,
          thinkingConfig: { includeThoughts: true },
          abortSignal: opts.signal,
          ...opts.config,
        },
      });
      let lastMeta;
      for await (const chunk of stream) {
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
      return { text: text.trim(), parts, model };
    } catch (err) {
      lastError = err;
      // Only fall back if nothing has streamed yet, so text is never duplicated.
      if (isRetryable(err) && !text) {
        opts.emit({ type: "status", text: `${model} is busy or out of free quota, switching model` });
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
}): Promise<T> {
  const ai = new GoogleGenAI({ apiKey: opts.apiKey });
  let lastError: unknown;
  for (const model of MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: opts.prompt,
        config: {
          systemInstruction: opts.system,
          responseMimeType: "application/json",
          responseJsonSchema: opts.schema,
          abortSignal: opts.signal,
        },
      });
      addTokens(opts.usage, response.usageMetadata);
      const raw = response.text;
      if (!raw) throw new UserFacingError("The model returned an empty answer. Try again.");
      return opts.parse(JSON.parse(raw));
    } catch (err) {
      lastError = err;
      if (isRetryable(err)) continue;
      throw err;
    }
  }
  throw lastError;
}
