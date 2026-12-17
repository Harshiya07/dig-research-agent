import { runChat } from "@/lib/server/agents";
import { missingKeys, ndjsonResponse, resolveKeys } from "@/lib/server/llm";
import { readJson } from "@/lib/server/request";
import { bad, historyOf, notesOf, str, topicOf } from "@/lib/server/validate";

export const maxDuration = 120;

/** Follow-up chat agent: streams an answer about the report as NDJSON. */
export async function POST(req: Request) {
  const body = await readJson<{ topic?: unknown; report?: unknown; notes?: unknown; history?: unknown }>(req, 600_000);
  if (body instanceof Response) return body;
  const topic = topicOf(body.topic);
  const report = str(body.report, 60_000);
  const notes = notesOf(body.notes);
  const history = historyOf(body.history);
  if (!topic || !report || !notes || !history) return bad("Missing report context or chat messages.");
  const keys = resolveKeys(req);
  const missing = missingKeys(keys, false);
  if (missing) return missing;

  return ndjsonResponse(async (emit) => {
    const { usage } = await runChat({
      geminiKey: keys.gemini!,
      tavilyKey: keys.tavily,
      topic,
      report,
      notes,
      history,
      emit,
      signal: req.signal,
    });
    emit({ type: "done", usage, stopReason: null });
  });
}
