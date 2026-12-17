import { runResearcher } from "@/lib/server/agents";
import { makeClient, ndjsonResponse, noKeyResponse, readJson, resolveApiKey } from "@/lib/server/llm";
import { bad, depthOf, str, topicOf } from "@/lib/server/validate";

export const maxDuration = 300;

/** Researcher agent: investigates one sub-question, streaming progress as NDJSON. */
export async function POST(req: Request) {
  const body = await readJson<{ topic?: unknown; depth?: unknown; sub?: { id?: unknown; question?: unknown; angle?: unknown } }>(req);
  if (body instanceof Response) return body;
  const topic = topicOf(body.topic);
  const id = str(body.sub?.id, 10);
  const question = str(body.sub?.question, 600);
  if (!topic || !id || !question) return bad("Missing topic or sub-question.");
  const key = resolveApiKey(req);
  if (!key) return noKeyResponse();

  const sub = { id, question, angle: str(body.sub?.angle, 80) ?? "" };
  return ndjsonResponse(async (emit) => {
    const { note, usage } = await runResearcher({
      client: makeClient(key),
      topic,
      sub,
      depth: depthOf(body.depth),
      emit,
      signal: req.signal,
    });
    emit({ type: "result", data: note });
    emit({ type: "done", usage, stopReason: null });
  });
}
