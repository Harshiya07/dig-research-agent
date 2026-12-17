import type { Content } from "@google/genai";
import { z } from "zod";
import {
  DEPTH_SETTINGS,
  type ChatMessage,
  type ClaimCheck,
  type Depth,
  type FactCheck,
  type Plan,
  type ResearchNote,
  type Source,
  type SubQuestion,
  type Usage,
} from "@/lib/types";
import { emptyUsage, jsonGemini, streamGemini, ThinkingLevel, UserFacingError, type Emit } from "./llm";
import { webSearch, type SearchHit } from "./tavily";

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Zod schema → plain JSON Schema for Gemini's structured output. */
function jsonSchema(schema: z.ZodType): unknown {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

function formatNotes(notes: ResearchNote[]): string {
  return notes
    .map((n) => `<research id="${n.id}" question="${n.question.replace(/"/g, "'")}">\n${n.notes}\n</research>`)
    .join("\n\n");
}

/* ------------------------------------------------------------------ */
/* 1. PLANNER: splits the question into focused sub-questions.          */
/* ------------------------------------------------------------------ */

const PlanSchema = z.object({
  title: z.string().describe("A short, specific title for the research report"),
  approach: z.string().describe("One or two sentences on how the question will be investigated"),
  subquestions: z
    .array(
      z.object({
        question: z.string().describe("A focused research question"),
        angle: z.string().describe("2-4 word label for this angle, e.g. 'Cost data' or 'Critics'"),
        queries: z.array(z.string()).describe("Web search queries for this sub-question, short and specific"),
      }),
    )
    .describe("Distinct, non-overlapping sub-questions that together answer the main question"),
});

export async function runPlanner(opts: {
  apiKey: string;
  topic: string;
  depth: Depth;
  signal?: AbortSignal;
}): Promise<{ plan: Plan; usage: Usage }> {
  const cfg = DEPTH_SETTINGS[opts.depth];
  const usage = emptyUsage();
  const parsed = await jsonGemini({
    apiKey: opts.apiKey,
    usage,
    signal: opts.signal,
    thinking: ThinkingLevel.LOW,
    schema: jsonSchema(PlanSchema),
    parse: (d) => PlanSchema.parse(d),
    system: `You are the planning agent of a research team. Today is ${today()}.
Break the user's question into exactly ${cfg.questions} distinct sub-questions that separate researchers will investigate in parallel.
Cover different angles (for example: core facts and data, recent developments, expert or critical views, practical implications). Avoid overlap.
For each sub-question write exactly ${cfg.queries} web search ${cfg.queries === 1 ? "query" : "queries"}: short (3-8 words), specific, like what an expert would type into a search engine. Add the year when recency matters.`,
    prompt: opts.topic,
  });

  if (parsed.subquestions.length === 0) throw new UserFacingError("The planner returned no plan. Try again.");
  const subquestions: SubQuestion[] = parsed.subquestions.slice(0, cfg.questions).map((s, i) => ({
    id: `R${i + 1}`,
    question: s.question,
    angle: s.angle,
    queries: (s.queries.length ? s.queries : [s.question]).slice(0, cfg.queries),
  }));
  return { plan: { title: parsed.title, approach: parsed.approach, subquestions }, usage };
}

/* ------------------------------------------------------------------ */
/* 2. RESEARCHER: searches the web for one sub-question, reads the      */
/*    pages and writes evidence notes with quotes and links.            */
/* ------------------------------------------------------------------ */

function formatHits(hits: SearchHit[]): string {
  return hits
    .map((h, i) => `<page n="${i + 1}" title="${h.title.replace(/"/g, "'")}" url="${h.url}">\n${h.content}\n</page>`)
    .join("\n\n");
}

export async function runResearcher(opts: {
  geminiKey: string;
  tavilyKey: string;
  topic: string;
  sub: SubQuestion;
  depth: Depth;
  emit: Emit;
  signal?: AbortSignal;
}): Promise<{ note: ResearchNote; usage: Usage }> {
  const { topic, sub, emit, signal } = opts;
  const cfg = DEPTH_SETTINGS[opts.depth];
  const usage = emptyUsage();
  const hits: SearchHit[] = [];
  const seen = new Set<string>();

  // Step 1: search the web (Tavily returns page text, so this also "reads" the pages).
  for (const query of sub.queries.slice(0, cfg.queries)) {
    emit({ type: "search", query });
    usage.searches++;
    const results = await webSearch({ apiKey: opts.tavilyKey, query, maxResults: cfg.results, signal });
    for (const r of results) {
      if (seen.has(r.url)) continue;
      seen.add(r.url);
      hits.push(r);
      usage.fetches++;
      emit({ type: "fetch", url: r.url });
      emit({ type: "source", title: r.title, url: r.url });
    }
  }
  if (hits.length === 0) throw new UserFacingError("Web search found nothing for this angle.");

  // Step 2: read the pages and write evidence notes.
  const { text } = await streamGemini({
    apiKey: opts.geminiKey,
    usage,
    emit,
    signal,
    tier: "fast",
    thinking: ThinkingLevel.LOW,
    system: `You are a research agent on a team. Today is ${today()}.
The team is answering: "${topic}"
Your assignment is ONE sub-question. You are given web pages found by search. Read them and extract the evidence that answers your sub-question.

Output research notes only (no preamble), in this format:
- One bullet per fact: the fact with specific numbers, dates and names, then a short supporting quote copied from the page in quotation marks, then the source as a Markdown link [Page title or publisher](url).
- 5-10 bullets, most important first. Then a final line starting "Caveats:" noting conflicts, gaps, outdated or weak evidence.
Only state facts that appear in the pages. Use only URLs from the pages. If the pages do not answer the sub-question, say so.`,
    contents: [
      {
        role: "user",
        parts: [{ text: `Sub-question (${sub.angle}): ${sub.question}\n\n${formatHits(hits)}` }],
      },
    ],
  });

  if (!text) throw new UserFacingError("Researcher returned no notes.");
  const sources: Source[] = hits.map((h) => ({ title: h.title, url: h.url }));
  return { note: { id: sub.id, question: sub.question, notes: text, sources }, usage };
}

/* ------------------------------------------------------------------ */
/* 3. WRITER: turns all research notes into one cited report.           */
/* ------------------------------------------------------------------ */

export async function runWriter(opts: {
  apiKey: string;
  topic: string;
  plan: Plan;
  notes: ResearchNote[];
  emit: Emit;
  signal?: AbortSignal;
}): Promise<{ report: string; usage: Usage }> {
  const { topic, plan, notes, emit, signal } = opts;
  const usage = emptyUsage();
  const { text } = await streamGemini({
    apiKey: opts.apiKey,
    usage,
    emit,
    signal,
    streamText: true,
    system: `You are the writing agent of a research team. Today is ${today()}.
You receive research notes gathered by other agents. Write the final report using ONLY facts from those notes, and cite them with the Markdown links the notes contain. Do not add facts or URLs that are not in the notes.

Never use LaTeX or $ math notation; write formulas and units as plain text (for example Li2S, CO2, 300 Wh/kg).

Output the report only, in GitHub-flavored Markdown:
# ${plan.title}
**TL;DR**: two or three sentences that answer the question directly.
## Key findings
A numbered list of 5-8 findings. Each finding is one or two sentences with specific facts and at least one inline source link.
## Source comparison
A table with columns: Source | Type | Main claim | Credibility. Then one short paragraph on where sources agree and conflict.
## Open questions
Bullets on what is uncertain, contested or missing from the evidence.
## Sources
A numbered list of every source cited, as [Title](url).`,
    contents: [
      {
        role: "user",
        parts: [{ text: `Question: ${topic}\n\nResearch plan: ${plan.approach}\n\n${formatNotes(notes)}` }],
      },
    ],
  });
  if (!text) throw new UserFacingError("The writer returned an empty report.");
  return { report: text, usage };
}

/* ------------------------------------------------------------------ */
/* 4. FACT-CHECKER: checks each key finding against the evidence.       */
/* ------------------------------------------------------------------ */

const FactCheckSchema = z.object({
  summary: z.string().describe("Two sentences on the overall reliability of the report"),
  claims: z.array(
    z.object({
      finding: z.number().int().describe("The number of the finding in the Key findings list"),
      claim: z.string().describe("The core factual claim, shortened to under 25 words"),
      verdict: z.enum(["verified", "weak", "unsupported"]),
      confidence: z.number().int().describe("0-100: how confident you are in the verdict"),
      reason: z.string().describe("One sentence: what in the evidence supports or fails to support it"),
      source_url: z.string().nullable().describe("The best supporting URL from the evidence, or null"),
    }),
  ),
});

const VERDICT_WEIGHT: Record<ClaimCheck["verdict"], number> = { verified: 1, weak: 0.5, unsupported: 0 };

export async function runFactChecker(opts: {
  apiKey: string;
  report: string;
  notes: ResearchNote[];
  signal?: AbortSignal;
}): Promise<{ check: FactCheck; usage: Usage }> {
  const usage = emptyUsage();
  const parsed = await jsonGemini({
    apiKey: opts.apiKey,
    usage,
    signal: opts.signal,
    thinking: ThinkingLevel.LOW,
    schema: jsonSchema(FactCheckSchema),
    parse: (d) => FactCheckSchema.parse(d),
    system: `You are a strict fact-checking agent. You get a research report and the evidence (research notes with quotes and source links) it was written from.
For EVERY item in the report's "Key findings" list, check whether the evidence supports it:
- verified: the evidence clearly states it, with a matching quote or number.
- weak: partly supported, overstated, vague, from a single low-quality source, or numbers do not quite match.
- unsupported: the evidence does not contain it, or contradicts it.
Judge only against the evidence provided. Be skeptical; do not give credit for plausible-sounding claims that are not in the evidence.`,
    prompt: `<report>\n${opts.report}\n</report>\n\n<evidence>\n${formatNotes(opts.notes)}\n</evidence>`,
  });

  const claims: ClaimCheck[] = parsed.claims.map((c) => ({
    ...c,
    confidence: Math.max(0, Math.min(100, Math.round(c.confidence))),
  }));
  // The trust score is computed here, not by the model, so it is consistent.
  const score = claims.length
    ? Math.round((claims.reduce((s, c) => s + VERDICT_WEIGHT[c.verdict], 0) / claims.length) * 100)
    : 0;
  return { check: { score, summary: parsed.summary, claims }, usage };
}

/* ------------------------------------------------------------------ */
/* 5. CHAT: answers follow-up questions. It can decide to call a        */
/*    web_search tool (function calling) when the report is not enough. */
/* ------------------------------------------------------------------ */

const MAX_TOOL_ROUNDS = 2;

export async function runChat(opts: {
  geminiKey: string;
  tavilyKey?: string;
  topic: string;
  report: string;
  notes: ResearchNote[];
  history: ChatMessage[];
  emit: Emit;
  signal?: AbortSignal;
}): Promise<{ usage: Usage }> {
  const { emit, signal } = opts;
  const usage = emptyUsage();
  const contents: Content[] = opts.history.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const canSearch = Boolean(opts.tavilyKey);

  const system = `You are the follow-up assistant for a research report. Today is ${today()}.
Answer the user's questions about the report below. Base answers on the report and its evidence first, and cite sources as Markdown links.
${canSearch ? "If the question needs information the evidence lacks (for example newer data), call the web_search tool, then say the answer comes from a new search and cite those pages." : ""}
Be concise: short paragraphs or bullets, under 250 words unless asked for more. Never use LaTeX or $ math notation; write formulas as plain text (for example Li2S).

Original question: ${opts.topic}

<report>
${opts.report}
</report>

<evidence>
${formatNotes(opts.notes)}
</evidence>`;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const allowTools = canSearch && round < MAX_TOOL_ROUNDS;
    const { parts } = await streamGemini({
      apiKey: opts.geminiKey,
      usage,
      emit,
      signal,
      tier: "fast",
      thinking: ThinkingLevel.LOW,
      streamText: true,
      system,
      contents,
      config: allowTools
        ? {
            tools: [
              {
                functionDeclarations: [
                  {
                    name: "web_search",
                    description: "Search the web for up-to-date information. Returns pages with their text.",
                    parametersJsonSchema: {
                      type: "object",
                      properties: { query: { type: "string", description: "A short, specific search query" } },
                      required: ["query"],
                    },
                  },
                ],
              },
            ],
          }
        : undefined,
    });

    const calls = parts.filter((p) => p.functionCall);
    if (!calls.length) break;

    // The model asked to search: run it, then give it the results and continue.
    contents.push({ role: "model", parts });
    const responses = [];
    for (const p of calls) {
      const query = String((p.functionCall!.args as { query?: unknown })?.query ?? "").slice(0, 300);
      emit({ type: "search", query });
      usage.searches++;
      const hits = query
        ? await webSearch({ apiKey: opts.tavilyKey!, query, maxResults: 4, signal })
        : [];
      hits.forEach((h) => emit({ type: "source", title: h.title, url: h.url }));
      responses.push({
        functionResponse: {
          id: p.functionCall!.id,
          name: "web_search",
          response: { results: hits.map((h) => ({ title: h.title, url: h.url, text: h.content.slice(0, 2000) })) },
        },
      });
    }
    contents.push({ role: "user", parts: responses });
  }
  return { usage };
}
