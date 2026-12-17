import { z } from "zod";
import {
  DEPTH_SETTINGS,
  type AskResult,
  type BlockRef,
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
You receive research notes gathered by other agents. Write a FORMAL research report using ONLY facts from those notes, and cite them with the Markdown links the notes contain. Do not add facts or URLs that are not in the notes.

Style: formal, objective, third person, as in a professional or academic report. No first person, no slang, no emojis, no exclamation marks. Write full paragraphs of 3-5 sentences. Never use LaTeX or $ math notation; write formulas and units as plain text (for example Li2S, CO2, 300 Wh/kg).

Output the report only, in GitHub-flavored Markdown, with exactly these sections:
# ${plan.title}
## Executive Summary
One or two paragraphs that answer the question directly and state the overall conclusion.
## 1. Introduction
One paragraph on the question, why it matters and how the research was carried out (web sources gathered by parallel research agents).
## 2. Key Findings
A numbered list of 5-8 findings. Each finding is two or three sentences with specific facts and at least one inline source link.
## 3. Source Comparison
A table with columns: Source | Type | Main claim | Credibility. Then one paragraph on where the sources agree and where they conflict.
## 4. Limitations and Open Questions
A paragraph, then bullets, on what is uncertain, contested or missing from the evidence.
## 5. Conclusion
One or two paragraphs with the final assessment.
## References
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
      finding: z.number().int().describe("The number of the finding in the Key Findings list"),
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
For EVERY item in the report's "Key Findings" numbered list, check whether the evidence supports it:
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
/* 5. Q&A: answers a question from the report first. If the report does */
/*    not cover it, searches the web and drafts a formal subsection the */
/*    user can choose to add to the report.                              */
/* ------------------------------------------------------------------ */

const ReportAnswerSchema = z.object({
  found: z.boolean().describe("true only if the report itself contains the answer"),
  answer: z.string().describe("If found: the answer, based only on the report. Otherwise an empty string."),
  block_ids: z.array(z.string()).describe("If found: ids of the 1-3 blocks that contain the answer, most relevant first"),
  search_query: z.string().describe("If not found: a short, specific web search query for the question"),
});

const WebAnswerSchema = z.object({
  answer: z.string().describe("A concise answer (under 180 words) with inline Markdown source links"),
  heading: z.string().describe("A short formal subsection title for this information, under 10 words"),
  addition: z
    .string()
    .describe("One or two formal paragraphs for the report that present this information, with inline [Title](url) citations"),
});

export async function runAsk(opts: {
  geminiKey: string;
  tavilyKey?: string;
  topic: string;
  question: string;
  blocks: BlockRef[];
  emit: Emit;
  signal?: AbortSignal;
}): Promise<{ result: AskResult; usage: Usage }> {
  const { emit, signal } = opts;
  const usage = emptyUsage();
  const ids = new Set(opts.blocks.map((b) => b.id));

  // Step 1: look in the report.
  emit({ type: "status", text: "Searching the report" });
  const fromReport = await jsonGemini({
    apiKey: opts.geminiKey,
    usage,
    signal,
    thinking: ThinkingLevel.LOW,
    schema: jsonSchema(ReportAnswerSchema),
    parse: (d) => ReportAnswerSchema.parse(d),
    system: `You answer questions about a research report. The report is given as numbered blocks like [B12].
Decide whether the report itself answers the question. Set found to true only if the blocks contain the needed facts; do not use outside knowledge.
If found: answer in 2-5 clear sentences using only the report, and list the ids of the 1-3 blocks that contain the answer.
If not found (or only partly): set found to false and write a web search query that would find the answer.
Never use LaTeX or $ math notation.`,
    prompt: `Report topic: ${opts.topic}\n\n<report>\n${opts.blocks.map((b) => `[${b.id}] ${b.text}`).join("\n")}\n</report>\n\nQuestion: ${opts.question}`,
  });

  const blockIds = fromReport.block_ids.filter((id) => ids.has(id)).slice(0, 3);
  if (fromReport.found && fromReport.answer.trim() && blockIds.length) {
    return { result: { source: "report", answer: fromReport.answer.trim(), blocks: blockIds }, usage };
  }

  if (!opts.tavilyKey) {
    return {
      result: { source: "none", answer: "The report does not cover this, and web search is not set up (add a Tavily key in Settings).", blocks: [] },
      usage,
    };
  }

  // Step 2: not in the report, so search the web.
  const query = (fromReport.search_query || opts.question).slice(0, 300);
  emit({ type: "status", text: "Not in the report, searching the web" });
  emit({ type: "search", query });
  usage.searches++;
  const hits = await webSearch({ apiKey: opts.tavilyKey, query, maxResults: 5, signal });
  hits.forEach((h) => emit({ type: "source", title: h.title, url: h.url }));
  if (!hits.length) {
    return { result: { source: "none", answer: "The report does not cover this, and the web search found nothing useful.", blocks: [] }, usage };
  }

  emit({ type: "status", text: "Reading the search results" });
  const web = await jsonGemini({
    apiKey: opts.geminiKey,
    usage,
    signal,
    thinking: ThinkingLevel.LOW,
    schema: jsonSchema(WebAnswerSchema),
    parse: (d) => WebAnswerSchema.parse(d),
    system: `You answer a question that a research report did not cover, using ONLY the web search results provided. Today is ${today()}.
Cite sources as Markdown links [Title](url) using only URLs from the results. If the results do not answer the question, say so plainly.
The "addition" is written in a formal, objective, third-person report style, in full paragraphs. Never use LaTeX or $ math notation.`,
    prompt: `Report topic: ${opts.topic}\nQuestion: ${opts.question}\n\n<results>\n${hits
      .map((h) => `<page title="${h.title.replace(/"/g, "'")}" url="${h.url}">\n${h.content.slice(0, 2500)}\n</page>`)
      .join("\n")}\n</results>`,
  });

  const cited = hits.filter((h) => web.answer.includes(h.url) || web.addition.includes(h.url));
  return {
    result: {
      source: "web",
      answer: web.answer.trim(),
      blocks: [],
      heading: web.heading.trim(),
      addition: web.addition.trim(),
      sources: (cited.length ? cited : hits).map((h) => ({ title: h.title, url: h.url })),
    },
    usage,
  };
}
