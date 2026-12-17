import { z } from "zod";
import {
  DEPTH_SETTINGS,
  type AskResult,
  type BlockRef,
  type ClaimCheck,
  type Depth,
  type FactCheck,
  type PageText,
  type Plan,
  type ResearchNote,
  type Source,
  type SubQuestion,
  type Usage,
} from "@/lib/types";
import { emptyUsage, jsonGemini, streamGemini, ThinkingLevel, UserFacingError, type Emit } from "./llm";
import { webSearch, type SearchHit } from "./tavily";
import { wikiLookup } from "./wikipedia";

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
The user gives a topic (or question) for an in-depth report that explains EVERYTHING important about it, not just a comparison of sources.
Break it into exactly ${cfg.questions} distinct sub-questions that separate researchers will investigate in parallel, so that together they cover the whole topic.
Pick the angles in this order of priority, merging neighbours when there are fewer researchers:
1. Background and explanation: what it is, definitions, history, how it works, key concepts.
2. Statistics and data: numbers, trends, market size, prevalence, measurements, with years.
3. Challenges: problems, causes, risks, criticisms.
4. Solutions: ways to address the challenges, best practices, recommendations, policies.
5. Current developments and future outlook.
Avoid overlap.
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
    // The first query also gets a Wikipedia article, for solid background.
    if (query === sub.queries[0]) {
      emit({ type: "search", query: `Wikipedia: ${query}` });
      const wiki = await wikiLookup(query, signal);
      if (wiki) results.unshift(wiki);
    }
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
The team is writing an in-depth report on: "${topic}"
Your assignment is ONE part of it. You are given web pages (and possibly a Wikipedia article) found by search. Read them carefully and extract everything useful for your part: explanations, definitions, how things work, causes, examples, and especially statistics.

Output research notes only (no preamble), in this format:
- One bullet per point: the point with specific numbers, dates and names, then a short supporting quote copied from the page in quotation marks, then the source as a Markdown link [Page title or publisher](url).
- Mark every statistic bullet with "STAT:" at the start, and include the year and the unit.
- 8-15 bullets, most important first. Then a final line starting "Caveats:" noting conflicts, gaps, outdated or weak evidence.
Only state facts that appear in the pages. Use only URLs from the pages. If the pages do not cover your part, say so.`,
    contents: [
      {
        role: "user",
        parts: [{ text: `Sub-question (${sub.angle}): ${sub.question}\n\n${formatHits(hits)}` }],
      },
    ],
  });

  if (!text) throw new UserFacingError("Researcher returned no notes.");
  const sources: Source[] = hits.map((h) => ({ title: h.title, url: h.url }));
  const pages = hits.map((h) => ({ title: h.title, url: h.url, text: h.content }));
  return { note: { id: sub.id, question: sub.question, notes: text, sources, pages }, usage };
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
You receive research notes gathered by other agents. Write a long, IN-DEPTH, FORMAL report that teaches the reader everything important about the topic: what it is, how it works, the numbers, the problems and how to solve them. It is an explanatory report, not a comparison of sources.
Use ONLY facts from the notes, and cite them inline with the Markdown links the notes contain. Do not add facts, numbers or URLs that are not in the notes. You may explain and connect the facts in your own words.

Style: formal, objective, third person, like a professional or academic report. No first person, no slang, no emojis. Write full paragraphs of 4-6 sentences. Never use LaTeX or $ math notation; write formulas and units as plain text (for example CO2, 300 Wh/kg).

Output the report only, in GitHub-flavored Markdown, with exactly these sections in this order:
# ${plan.title}
## Abstract
One paragraph (120-180 words) summarising the topic, the main facts and the conclusion.
## 1. Introduction
Two paragraphs: what the topic is, why it matters now, and what this report covers.
## 2. Background and Detailed Explanation
The longest section. Use 3-5 subsections (### headings) that explain the topic in depth: definitions, history, how it works, key concepts, types or components, examples. Several paragraphs in total.
## 3. Statistics and Key Data
One introductory paragraph, then a table with columns: Indicator | Value | Year | Source (one row per statistic from the notes marked STAT:, at least 4 rows if the notes have them), then a paragraph interpreting the numbers.
## 4. Current Developments
One or two paragraphs on recent events, trends and the current state.
## 5. Challenges and Issues
A short paragraph, then a bulleted list where each bullet starts with a **bold challenge name** followed by one or two explanatory sentences.
## 6. Solutions and Recommendations
A short paragraph, then a numbered list of practical ways to address the challenges, each starting with a **bold name** followed by one or two sentences on how it helps.
## 7. Block Diagram
One sentence introducing the diagram, then a fenced code block with the language "diagram" containing ONLY this JSON (no comments):
{"title": "short diagram title", "layers": [["box", "box"], ["box"], ["box", "box", "box"]]}
The layers flow from top to bottom (each layer leads to the next), for example causes -> core process -> effects -> solutions, or inputs -> components -> outputs. Use 3-5 layers, 1-4 boxes per layer, and 2-6 words per box. Then one paragraph explaining the diagram.
## 8. Conclusion
Two paragraphs: the overall assessment and the outlook.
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
      claim: z.string().describe("The factual claim as stated in the report, shortened to under 30 words"),
      cited_url: z.string().nullable().describe("The URL the report cites for this claim, or null if it cites none"),
      verdict: z.enum(["verified", "weak", "unsupported"]),
      quote: z
        .string()
        .describe("A sentence copied EXACTLY, word for word, from a source page that supports the claim. Empty string if none exists."),
      confidence: z.number().int().describe("0-100: how confident you are in the verdict"),
      reason: z.string().describe("One sentence explaining the verdict"),
    }),
  ),
});

const VERDICT_WEIGHT: Record<ClaimCheck["verdict"], number> = { verified: 1, weak: 0.5, unsupported: 0 };

/** Lowercase, plain quotes, punctuation and spaces collapsed, so a copied quote can be found in page text. */
function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/(\d),(\d)/g, "$1$2")
    .replace(/[^a-z0-9.%$']+/g, " ")
    .trim();
}

function sameUrl(a: string, b: string): boolean {
  const clean = (u: string) => u.replace(/^https?:\/\/(www\.)?/, "").replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase();
  return clean(a) === clean(b);
}

/** Numbers in the claim (not years), e.g. "11", "8.5", "33%". */
function keyNumbers(s: string): string[] {
  return (normalize(s).match(/\d+(\.\d+)?/g) ?? []).filter((n) => !/^(19|20)\d\d$/.test(n));
}

/**
 * The model's verdict is not trusted on its own. Code checks that its quote
 * really appears in the source text, in the page the report cited, and that
 * the claim's numbers are in the quote. Failed checks lower the verdict.
 */
function auditClaim(c: z.infer<typeof FactCheckSchema>["claims"][number], pages: PageText[]): Omit<ClaimCheck, "finding"> {
  const out = {
    claim: c.claim,
    verdict: c.verdict,
    confidence: Math.max(0, Math.min(100, Math.round(c.confidence))),
    reason: c.reason,
    source_url: c.cited_url,
    quote: c.quote.trim() || undefined,
    overruled: undefined as string | undefined,
  };
  if (out.verdict === "unsupported" || !pages.length) return out;
  const downgrade = (to: "weak" | "unsupported", why: string) => {
    if (VERDICT_WEIGHT[to] < VERDICT_WEIGHT[out.verdict]) out.verdict = to;
    out.overruled = out.overruled ? `${out.overruled} ${why}` : why;
  };

  const quote = normalize(c.quote);
  if (quote.length < 15) {
    downgrade("unsupported", "No supporting quote was given.");
    return out;
  }
  const holder = pages.find((p) => normalize(p.text).includes(quote));
  if (!holder) {
    downgrade("unsupported", "The quote does not appear in any source page.");
    return out;
  }
  out.source_url = holder.url;
  if (!c.cited_url) downgrade("weak", "The report does not cite a source for this claim.");
  else if (!sameUrl(c.cited_url, holder.url)) downgrade("weak", "The supporting text is in a different source than the one cited.");
  const missing = keyNumbers(c.claim).filter((n) => !quote.includes(n));
  if (missing.length) downgrade("weak", `The number(s) ${missing.join(", ")} are not in the supporting quote.`);
  return out;
}

export async function runFactChecker(opts: {
  apiKey: string;
  report: string;
  notes: ResearchNote[];
  pages: PageText[];
  signal?: AbortSignal;
}): Promise<{ check: FactCheck; usage: Usage }> {
  const usage = emptyUsage();
  // Check against the original pages when available (independent of the
  // researchers' notes); fall back to the notes for older saved reports.
  const evidence = opts.pages.length
    ? opts.pages.map((p) => `<page url="${p.url}" title="${p.title.replace(/"/g, "'")}">\n${p.text}\n</page>`).join("\n\n")
    : formatNotes(opts.notes);

  const parsed = await jsonGemini({
    apiKey: opts.apiKey,
    usage,
    signal: opts.signal,
    timeoutMs: 100_000,
    schema: jsonSchema(FactCheckSchema),
    parse: (d) => FactCheckSchema.parse(d),
    system: `You are a strict, independent fact-checking agent. You get a research report and the ORIGINAL web pages its research came from.
Extract 10-15 factual claims from the report: EVERY statistic in the statistics table and text (numbers, percentages, amounts, dates), plus the most important specific facts from the other sections. Do not pick only easy claims.
For each claim, look for it in the source pages:
- verified: a page states the same fact with the same numbers.
- weak: a page only partly supports it, the numbers differ, it is overstated or generalised, or it is from a clearly low-quality page.
- unsupported: no page states it.
Copy the supporting sentence EXACTLY as it appears in the page into "quote" (it will be checked by a program, so do not paraphrase). If there is none, use an empty string and mark the claim unsupported.
Be skeptical. A plausible claim that is not in the pages is unsupported.`,
    prompt: `<report>\n${opts.report}\n</report>\n\n<sources>\n${evidence}\n</sources>`,
  });

  const claims: ClaimCheck[] = parsed.claims.slice(0, 15).map((c, i) => ({ finding: i + 1, ...auditClaim(c, opts.pages) }));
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
