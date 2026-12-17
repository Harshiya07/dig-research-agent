// Types shared by the browser and the server.

export type Depth = "quick" | "standard" | "deep";

export const DEPTH_SETTINGS: Record<
  Depth,
  { questions: number; queries: number; results: number; label: string; hint: string }
> = {
  quick: { questions: 3, queries: 1, results: 4, label: "QUICK", hint: "3 researchers · 3 searches" },
  standard: { questions: 4, queries: 2, results: 4, label: "STANDARD", hint: "4 researchers · 8 searches" },
  deep: { questions: 5, queries: 2, results: 5, label: "DEEP", hint: "5 researchers · 10 searches" },
};

export type Source = { title: string; url: string };

export type SubQuestion = { id: string; question: string; angle: string; queries: string[] };

export type Plan = { title: string; approach: string; subquestions: SubQuestion[] };

/** The text of a page a researcher read (kept so the fact-checker can check claims against it). */
export type PageText = { title: string; url: string; text: string };

export type ResearchNote = {
  id: string;
  question: string;
  notes: string;
  sources: Source[];
  /** Original page text. Sent only to the fact-checker, never stored. */
  pages?: PageText[];
};

export type Verdict = "verified" | "weak" | "unsupported";

export type ClaimCheck = {
  finding: number;
  claim: string;
  verdict: Verdict;
  confidence: number;
  reason: string;
  source_url: string | null;
  /** The sentence from the source page that supports the claim, checked in code. */
  quote?: string;
  /** Set when the code check overruled the model's verdict. */
  overruled?: string;
};

export type FactCheck = {
  score: number;
  summary: string;
  claims: ClaimCheck[];
};

export type Usage = { input: number; output: number; searches: number; fetches: number };

/** A report block sent to the Q&A agent (see lib/client/blocks.ts). */
export type BlockRef = { id: string; text: string };

/**
 * The Q&A agent's answer.
 *  - report: found in the report; `blocks` are the ids to highlight.
 *  - web: not in the report, answered from a new web search; `heading` and
 *    `addition` are a formal subsection the user can add to the report.
 *  - none: not in the report and web search is not available.
 */
export type AskResult = {
  source: "report" | "web" | "none";
  answer: string;
  blocks: string[];
  heading?: string;
  addition?: string;
  sources?: Source[];
};

/** One question and answer in the Q&A panel. */
export type QA = {
  id: string;
  question: string;
  status: "working" | "done" | "error";
  progress?: string;
  result?: AskResult;
  error?: string;
  /** For web answers: whether the user added it to the report. */
  added?: "yes" | "no";
  /** Block ids of the text added to the report, to show it again. */
  addedBlocks?: string[];
};

/** Events streamed (as newline-delimited JSON) from the streaming API routes. */
export type StreamEvent =
  | { type: "status"; text: string }
  | { type: "thinking"; text: string }
  | { type: "search"; query: string }
  | { type: "fetch"; url: string }
  | { type: "source"; title: string; url: string }
  | { type: "text"; text: string }
  | { type: "result"; data: unknown }
  | { type: "done"; usage: Usage; stopReason: string | null }
  | { type: "error"; message: string };
