import Anthropic from "@anthropic-ai/sdk";
import type { StreamEvent, Usage } from "@/lib/types";

export const MODEL = "claude-opus-5-5";

export type Emit = (e: StreamEvent) => void;

/** API key from the request header (bring-your-own-key) or the server environment. */
export function resolveApiKey(req: Request): string | null {
  return req.headers.get("x-user-api-key")?.trim() || process.env.ANTHROPIC_API_KEY || null;
}

export function makeClient(apiKey: string): Anthropic {
  return new Anthropic({ apiKey });
}

export function emptyUsage(): Usage {
  return { input: 0, output: 0, searches: 0, fetches: 0 };
}

export function addUsage(total: Usage, u: Anthropic.Beta.BetaUsage | Anthropic.Usage): void {
  total.input +=
    u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  total.output += u.output_tokens;
}

/** Turn any thrown error into a short message that is safe to show users. */
export function errorMessage(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "Invalid API key.";
  if (err instanceof Anthropic.PermissionDeniedError) return "This API key is not allowed to do that.";
  if (err instanceof Anthropic.RateLimitError) return "Rate limited. Wait a moment and try again.";
  if (err instanceof Anthropic.BadRequestError) return `Bad request: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `API error ${err.status ?? ""}: ${err.message}`;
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

/**
 * Run one streaming Messages API call that may use the server-side web tools,
 * forwarding progress as events. Handles `pause_turn` (a long server-tool turn
 * the API paused) by sending the turn back so the model can carry on.
 * Returns the final text and token usage.
 */
export async function runAgentTurn(opts: {
  client: Anthropic;
  params: Omit<Anthropic.Beta.MessageCreateParamsStreaming, "stream" | "messages">;
  messages: Anthropic.Beta.BetaMessageParam[];
  emit: Emit;
  signal?: AbortSignal;
  streamText?: boolean;
  maxContinuations?: number;
}): Promise<{ text: string; usage: Usage; stopReason: string | null }> {
  const { client, params, emit, signal, streamText = false, maxContinuations = 4 } = opts;
  const messages = [...opts.messages];
  const usage = emptyUsage();
  const seen = new Set<string>();
  let text = "";
  let stopReason: string | null = null;

  for (let turn = 0; turn <= maxContinuations; turn++) {
    const stream = client.beta.messages.stream({ ...params, messages }, { signal });

    stream.on("thinking", (delta) => emit({ type: "thinking", text: delta }));
    if (streamText) stream.on("text", (delta) => emit({ type: "text", text: delta }));
    stream.on("contentBlock", (block) => {
      if (block.type === "server_tool_use") {
        const input = (block.input ?? {}) as { query?: string; url?: string };
        if (block.name === "web_search" && input.query) {
          usage.searches++;
          emit({ type: "search", query: input.query });
        } else if (block.name === "web_fetch" && input.url) {
          usage.fetches++;
          emit({ type: "fetch", url: input.url });
        }
      } else if (block.type === "web_search_tool_result") {
        // A successful search returns a list; an error returns one object.
        if (Array.isArray(block.content)) {
          for (const r of block.content) {
            if (r.type === "web_search_result" && !seen.has(r.url)) {
              seen.add(r.url);
              emit({ type: "source", title: r.title || hostOf(r.url), url: r.url });
            }
          }
        } else {
          emit({ type: "status", text: `Search error: ${block.content.error_code}` });
        }
      } else if (block.type === "web_fetch_tool_result") {
        const c = block.content as { type: string; url?: string; error_code?: string };
        if (c.type === "web_fetch_result" && c.url && !seen.has(c.url)) {
          seen.add(c.url);
          emit({ type: "source", title: hostOf(c.url), url: c.url });
        } else if (c.error_code) {
          emit({ type: "status", text: `Could not open page: ${c.error_code}` });
        }
      }
    });

    const message = await stream.finalMessage();
    addUsage(usage, message.usage);
    stopReason = message.stop_reason;
    for (const block of message.content) {
      if (block.type === "text") text += block.text;
    }

    if (message.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: message.content });
      continue;
    }
    if (message.stop_reason === "refusal") {
      throw new Error("The model declined this request. Try rephrasing it.");
    }
    break;
  }

  return { text: text.trim(), usage, stopReason };
}

/** Read and size-check a JSON body. Returns a 400 Response on bad input. */
export async function readJson<T>(req: Request, maxBytes = 400_000): Promise<T | Response> {
  const raw = await req.text();
  if (raw.length > maxBytes) return Response.json({ error: "Request too large." }, { status: 413 });
  try {
    return JSON.parse(raw) as T;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
}

export function noKeyResponse(): Response {
  return Response.json(
    { error: "No API key. Add your Anthropic API key in Settings." },
    { status: 401 },
  );
}
