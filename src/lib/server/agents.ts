import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import {
  DEPTH_SETTINGS,
  type ChatMessage,
  type ClaimCheck,
  type Depth,
  type FactCheck,
  type Plan,
  type ResearchNote,
  type SubQuestion,
  type Usage,
} from "@/lib/types";
import { MODEL, addUsage, emptyUsage, runAgentTurn, type Emit } from "./llm";

// Server-side fallback: if Opus declines a request for safety reasons,
// the API re-runs it on a fallback model chosen for the refusal category.
const FALLBACK = {
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default" as const,
};

function today(): string {
  return new Date().toISOString().slice(0, 10);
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
        question: z.string().describe("A focused, searchable research question"),
        angle: z.string().describe("2-4 word label for this angle, e.g. 'Cost data' or 'Critics'"),
      }),
    )
    .describe("Distinct, non-overlapping sub-questions that together answer the main question"),
});

export async function runPlanner(
  client: Anthropic,
  topic: string,
  depth: Depth,
): Promise<{ plan: Plan; usage: Usage }> {
  const n = DEPTH_SETTINGS[depth].questions;
  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(PlanSchema) },
    system: `You are the planning agent in a research team. Today is ${today()}.
Break the user's question into exactly ${n} distinct sub-questions that separate researchers can investigate in parallel.
Cover different angles (for example: core facts and data, recent developments, expert or critical views, practical implications). Avoid overlap. Each sub-question must be answerable with web search.`,
    messages: [{ role: "user", content: topic }],
  });

  if (response.stop_reason === "refusal") throw new Error("The planner declined this topic. Try rephrasing it.");
  const parsed = response.parsed_output;
  if (!parsed || parsed.subquestions.length === 0) throw new Error("The planner returned no plan. Try again.");

  const usage = emptyUsage();
  addUsage(usage, response.usage);
  const subquestions: SubQuestion[] = parsed.subquestions.slice(0, n).map((s, i) => ({
    id: `R${i + 1}`,
    question: s.question,
    angle: s.angle,
  }));
  return { plan: { title: parsed.title, approach: parsed.approach, subquestions }, usage };
}

/* ------------------------------------------------------------------ */
/* 2. RESEARCHER: investigates one sub-question on the web.             */
/* ------------------------------------------------------------------ */

export async function runResearcher(opts: {
  client: Anthropic;
  topic: string;
  sub: SubQuestion;
  depth: Depth;
  emit: Emit;
  signal?: AbortSignal;
}): Promise<{ note: ResearchNote; usage: Usage }> {
  const { client, topic, sub, depth, emit, signal } = opts;
  const cfg = DEPTH_SETTINGS[depth];
  const sources: { title: string; url: string }[] = [];

  const { text, usage } = await runAgentTurn({
    client,
    emit: (e) => {
      if (e.type === "source") sources.push({ title: e.title, url: e.url });
      emit(e);
    },
    signal,
    params: {
      model: MODEL,
      max_tokens: 16000,
      ...FALLBACK,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "low" },
      tools: [
        { type: "web_search_20260318", name: "web_search", max_uses: cfg.searches },
        { type: "web_fetch_20260318", name: "web_fetch", max_uses: cfg.fetches },
      ],
      system: `You are a research agent on a team. Today is ${today()}.
The team is answering: "${topic}"
Your assignment is ONE sub-question. Investigate it with web search, and open pages with web_fetch when snippets are not enough. Prefer primary sources, official data and reputable outlets.

When done, output research notes only (no preamble) in this format:
- One bullet per fact: the fact with specific numbers, dates and names, then a short supporting quote in quotation marks, then the source as a Markdown link [Publisher or title](url).
- 5-10 bullets. Then a final line starting "Caveats:" noting conflicts, gaps or weak evidence.
Only state facts you saw in a source. Never invent URLs.`,
    },
    messages: [{ role: "user", content: `Sub-question (${sub.angle}): ${sub.question}` }],
  });

  if (!text) throw new Error("Researcher returned no notes.");
  return { note: { id: sub.id, question: sub.question, notes: text, sources }, usage };
}

/* ------------------------------------------------------------------ */
/* 3. WRITER: turns all research notes into one cited report.           */
/* ------------------------------------------------------------------ */

function formatNotes(notes: ResearchNote[]): string {
  return notes
    .map((n) => `<research id="${n.id}" question="${n.question.replace(/"/g, "'")}">\n${n.notes}\n</research>`)
    .join("\n\n");
}

export async function runWriter(opts: {
  client: Anthropic;
  topic: string;
  plan: Plan;
  notes: ResearchNote[];
  emit: Emit;
  signal?: AbortSignal;
}): Promise<{ report: string; usage: Usage }> {
  const { client, topic, plan, notes, emit, signal } = opts;
  const { text, usage, stopReason } = await runAgentTurn({
    client,
    emit,
    signal,
    streamText: true,
    params: {
      model: MODEL,
      max_tokens: 32000,
      ...FALLBACK,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "medium" },
      system: `You are the writing agent of a research team. Today is ${today()}.
You receive research notes gathered by other agents. Write the final report using ONLY facts from those notes, and cite them with the Markdown links the notes contain. Do not add facts or URLs that are not in the notes.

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
    },
    messages: [
      {
        role: "user",
        content: `Question: ${topic}\n\nResearch plan: ${plan.approach}\n\n${formatNotes(notes)}`,
      },
    ],
  });
  if (stopReason === "max_tokens") emit({ type: "status", text: "Report hit the length limit and may be cut off." });
  return { report: text, usage };
}

/* ------------------------------------------------------------------ */
/* 4. FACT-CHECKER: checks each key finding against the evidence.       */
/* ------------------------------------------------------------------ */

const FactCheckSchema = z.object({
  summary: z.string().describe("Two sentences on overall reliability of the report"),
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
  client: Anthropic;
  report: string;
  notes: ResearchNote[];
}): Promise<{ check: FactCheck; usage: Usage }> {
  const { client, report, notes } = opts;
  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "medium", format: zodOutputFormat(FactCheckSchema) },
    system: `You are a strict fact-checking agent. You get a research report and the evidence (research notes with quotes and source links) it was written from.
For EVERY item in the report's "Key findings" list, check whether the evidence supports it:
- verified: the evidence clearly states it, with a matching quote or number.
- weak: partly supported, overstated, vague, from a single low-quality source, or numbers do not quite match.
- unsupported: the evidence does not contain it, or contradicts it.
Judge only against the evidence provided. Be skeptical; do not give credit for plausible-sounding claims that are not in the evidence.`,
    messages: [
      {
        role: "user",
        content: `<report>\n${report}\n</report>\n\n<evidence>\n${formatNotes(notes)}\n</evidence>`,
      },
    ],
  });

  if (response.stop_reason === "refusal") throw new Error("The fact-checker declined this report.");
  const parsed = response.parsed_output;
  if (!parsed) throw new Error("The fact-checker returned no result.");

  const claims: ClaimCheck[] = parsed.claims.map((c) => ({
    ...c,
    confidence: Math.max(0, Math.min(100, Math.round(c.confidence))),
  }));
  // The trust score is computed here, not by the model, so it is consistent.
  const score = claims.length
    ? Math.round((claims.reduce((s, c) => s + VERDICT_WEIGHT[c.verdict], 0) / claims.length) * 100)
    : 0;
  const usage = emptyUsage();
  addUsage(usage, response.usage);
  return { check: { score, summary: parsed.summary, claims }, usage };
}

/* ------------------------------------------------------------------ */
/* 5. CHAT: answers follow-up questions about the finished report.     */
/* ------------------------------------------------------------------ */

export async function runChat(opts: {
  client: Anthropic;
  topic: string;
  report: string;
  notes: ResearchNote[];
  history: ChatMessage[];
  emit: Emit;
  signal?: AbortSignal;
}): Promise<{ usage: Usage }> {
  const { client, topic, report, notes, history, emit, signal } = opts;
  const { usage } = await runAgentTurn({
    client,
    emit,
    signal,
    streamText: true,
    params: {
      model: MODEL,
      max_tokens: 16000,
      ...FALLBACK,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "low" },
      tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 2 }],
      system: `You are the follow-up assistant for a research report. Today is ${today()}.
Answer the user's questions about the report below. Base answers on the report and its evidence first, and cite sources as Markdown links. If the question needs information the evidence lacks, you may use web_search (at most twice) and say that the answer comes from new searching. Be concise: short paragraphs or bullets, under 250 words unless asked for more.

Original question: ${topic}

<report>
${report}
</report>

<evidence>
${formatNotes(notes)}
</evidence>`,
    },
    messages: history.map((m) => ({ role: m.role, content: m.content })),
  });
  return { usage };
}
