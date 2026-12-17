import Anthropic from "@anthropic-ai/sdk";

export type Depth = "quick" | "standard" | "deep";

export type AgentEvent =
  | { type: "status"; text: string }
  | { type: "thinking"; text: string }
  | { type: "search"; query: string }
  | { type: "fetch"; url: string }
  | { type: "source"; title: string; url: string }
  | { type: "text"; text: string }
  | {
      type: "done";
      stopReason: string | null;
      usage: { input: number; output: number; searches: number; fetches: number };
      elapsedMs: number;
    }
  | { type: "error"; message: string };

const MODEL = "claude-opus-5-5";

const DEPTH_CONFIG: Record<
  Depth,
  { searches: number; fetches: number; effort: "low" | "medium" | "high"; words: string }
> = {
  quick: { searches: 3, fetches: 2, effort: "low", words: "400-600" },
  standard: { searches: 6, fetches: 4, effort: "medium", words: "800-1200" },
  deep: { searches: 10, fetches: 6, effort: "high", words: "1500-2200" },
};

const MAX_CONTINUATIONS = 6;

function systemPrompt(words: string): string {
  return `You are a research agent. Given a topic or question, you investigate it on the web and deliver a well-sourced research report.

How to work:
- Plan briefly, then search the web from several angles. Prefer primary sources, official documentation, reputable news and peer-reviewed work.
- Open the most promising pages with web_fetch when search snippets are not enough.
- Compare sources. Note where they agree, where they disagree, and how recent and credible each one is.
- Do not write any visible text until your research is complete. Your visible text output is the report itself and nothing else.

Report format (GitHub-flavored Markdown, about ${words} words):
# <Clear title>
**TL;DR** — two or three sentences answering the question directly.
## Key findings
Numbered findings, each with inline source links like [Source name](url).
## Source comparison
A Markdown table with columns: Source | Type | Main claim | Credibility. Then a short paragraph on agreements and conflicts.
## Open questions
Bullets on what remains uncertain or contested.
## Sources
A numbered list of every source used, as [Title](url).

Be factual and specific (numbers, dates, names). If evidence is thin or conflicting, say so plainly instead of guessing.`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export async function runResearch(opts: {
  topic: string;
  depth: Depth;
  apiKey?: string;
  signal?: AbortSignal;
  emit: (e: AgentEvent) => void;
}): Promise<void> {
  const { topic, depth, emit, signal } = opts;
  const cfg = DEPTH_CONFIG[depth];
  const client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  const started = Date.now();

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: `Research topic: ${topic}` },
  ];

  const seen = new Set<string>();
  let input = 0;
  let output = 0;
  let searches = 0;
  let fetches = 0;
  let stopReason: string | null = null;

  emit({ type: "status", text: `Agent online · model ${MODEL} · depth ${depth}` });

  for (let turn = 0; turn <= MAX_CONTINUATIONS; turn++) {
    const stream = client.beta.messages.stream(
      {
        model: MODEL,
        max_tokens: 64000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: cfg.effort },
        system: systemPrompt(cfg.words),
        tools: [
          { type: "web_search_20260318", name: "web_search", max_uses: cfg.searches },
          { type: "web_fetch_20260318", name: "web_fetch", max_uses: cfg.fetches },
        ],
        messages,
      },
      { signal },
    );

    stream.on("thinking", (delta) => emit({ type: "thinking", text: delta }));
    stream.on("text", (delta) => emit({ type: "text", text: delta }));
    stream.on("contentBlock", (block) => {
      if (block.type === "server_tool_use") {
        const inp = (block.input ?? {}) as { query?: string; url?: string };
        if (block.name === "web_search" && inp.query) {
          searches++;
          emit({ type: "search", query: inp.query });
        } else if (block.name === "web_fetch" && inp.url) {
          fetches++;
          emit({ type: "fetch", url: inp.url });
        }
      } else if (block.type === "web_search_tool_result") {
        // Success content is a list; an error is a single object.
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
          emit({ type: "status", text: `Fetch error: ${c.error_code}` });
        }
      }
    });

    const message = await stream.finalMessage();
    input +=
      message.usage.input_tokens +
      (message.usage.cache_read_input_tokens ?? 0) +
      (message.usage.cache_creation_input_tokens ?? 0);
    output += message.usage.output_tokens;
    stopReason = message.stop_reason;

    if (message.stop_reason === "pause_turn") {
      // Long server-tool turn paused: send it back so the server continues.
      messages.push({ role: "assistant", content: message.content });
      emit({ type: "status", text: "Continuing research…" });
      continue;
    }
    if (message.stop_reason === "refusal") {
      emit({
        type: "error",
        message: "The model declined this request. Try rephrasing the topic.",
      });
    } else if (message.stop_reason === "max_tokens") {
      emit({ type: "status", text: "Report hit the length limit and may be cut off." });
    }
    break;
  }

  emit({
    type: "done",
    stopReason,
    usage: { input, output, searches, fetches },
    elapsedMs: Date.now() - started,
  });
}
