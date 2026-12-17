import { runResearcher } from "@/lib/server/agents";
import { missingKeys, ndjsonResponse, resolveKeys } from "@/lib/server/llm";
import { readJson } from "@/lib/server/request";
import { bad, depthOf, str, topicOf } from "@/lib/server/validate";

export const maxDuration = 120;

/** Researcher agent: searches and reads the web for one sub-question, streaming progress as NDJSON. */
export async function POST(req: Request) {
  const body = await readJson<{
    topic?: unknown;
    depth?: unknown;
    sub?: { id?: unknown; question?: unknown; angle?: unknown; queries?: unknown };
  }>(req);
  if (body instanceof Response) return body;
  const topic = topicOf(body.topic);
  const id = str(body.sub?.id, 10);
  const question = str(body.sub?.question, 600);
  const queries = Array.isArray(body.sub?.queries)
    ? body.sub.queries.map((q) => str(q, 200)).filter((q): q is string => Boolean(q)).slice(0, 3)
    : [];
  if (!topic || !id || !question) return bad("Missing topic or sub-question.");
  const keys = resolveKeys(req);
  const missing = missingKeys(keys, true);
  if (missing) return missing;

  const sub = { id, question, angle: str(body.sub?.angle, 80) ?? "", queries: queries.length ? queries : [question.slice(0, 200)] };
  return ndjsonResponse(async (emit) => {
    const { note, usage } = await runResearcher({
      geminiKey: keys.gemini!,
      tavilyKey: keys.tavily!,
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
