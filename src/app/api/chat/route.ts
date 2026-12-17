import { runChat } from "@/lib/server/agents";
import { makeClient, ndjsonResponse, noKeyResponse, readJson, resolveApiKey } from "@/lib/server/llm";
import { bad, historyOf, notesOf, str, topicOf } from "@/lib/server/validate";

export const maxDuration = 300;

/** Follow-up chat agent: streams an answer about the report as NDJSON. */
export async function POST(req: Request) {
  const body = await readJson<{ topic?: unknown; report?: unknown; notes?: unknown; history?: unknown }>(req, 600_000);
  if (body instanceof Response) return body;
  const topic = topicOf(body.topic);
  const report = str(body.report, 60_000);
  const notes = notesOf(body.notes);
  const history = historyOf(body.history);
  if (!topic || !report || !notes || !history) return bad("Missing report context or chat messages.");
  const key = resolveApiKey(req);
  if (!key) return noKeyResponse();

  return ndjsonResponse(async (emit) => {
    const { usage } = await runChat({ client: makeClient(key), topic, report, notes, history, emit, signal: req.signal });
    emit({ type: "done", usage, stopReason: null });
  });
}
