// Types shared by the browser and the server.

export type Depth = "quick" | "standard" | "deep";

export const DEPTH_SETTINGS: Record<
  Depth,
  { questions: number; searches: number; fetches: number; label: string; hint: string }
> = {
  quick: { questions: 2, searches: 2, fetches: 1, label: "QUICK", hint: "2 researchers · ~1 min" },
  standard: { questions: 3, searches: 3, fetches: 2, label: "STANDARD", hint: "3 researchers · ~2 min" },
  deep: { questions: 4, searches: 4, fetches: 3, label: "DEEP", hint: "4 researchers · ~3 min" },
};

export type Source = { title: string; url: string };

export type SubQuestion = { id: string; question: string; angle: string };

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
