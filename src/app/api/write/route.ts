import { runWriter } from "@/lib/server/agents";
import { makeClient, ndjsonResponse, noKeyResponse, readJson, resolveApiKey } from "@/lib/server/llm";
import { bad, notesOf, planOf, topicOf } from "@/lib/server/validate";

export const maxDuration = 300;

/** Writer agent: streams the report text as NDJSON. */
export async function POST(req: Request) {
  const body = await readJson<{ topic?: unknown; plan?: unknown; notes?: unknown }>(req);
  if (body instanceof Response) return body;
  const topic = topicOf(body.topic);
  const plan = planOf(body.plan);
  const notes = notesOf(body.notes);
  if (!topic || !plan || !notes) return bad("Missing topic, plan or research notes.");
  const key = resolveApiKey(req);
  if (!key) return noKeyResponse();

  return ndjsonResponse(async (emit) => {
    const { usage } = await runWriter({ client: makeClient(key), topic, plan, notes, emit, signal: req.signal });
    emit({ type: "done", usage, stopReason: null });
  });
}
