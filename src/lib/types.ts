// Types shared by the browser and the server.

export type Depth = "quick" | "standard" | "deep";

export const DEPTH_SETTINGS: Record<
  Depth,
  { questions: number; queries: number; results: number; label: string; hint: string }
> = {
  quick: { questions: 2, queries: 1, results: 4, label: "QUICK", hint: "2 researchers · 2 searches" },
  standard: { questions: 3, queries: 2, results: 4, label: "STANDARD", hint: "3 researchers · 6 searches" },
  deep: { questions: 4, queries: 2, results: 5, label: "DEEP", hint: "4 researchers · 8 searches" },
};

export type Source = { title: string; url: string };

export type SubQuestion = { id: string; question: string; angle: string; queries: string[] };

export type Plan = { title: string; approach: string; subquestions: SubQuestion[] };

export type ResearchNote = {
  id: string;
  question: string;
  notes: string;
  sources: Source[];
};

export type Verdict = "verified" | "weak" | "unsupported";

export type ClaimCheck = {
  finding: number;
  claim: string;
  verdict: Verdict;
  confidence: number;
  reason: string;
  source_url: string | null;
};

export type FactCheck = {
  score: number;
  summary: string;
  claims: ClaimCheck[];
};

export type Usage = { input: number; output: number; searches: number; fetches: number };

export type ChatMessage = { role: "user" | "assistant"; content: string };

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
