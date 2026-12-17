import { runAsk } from "@/lib/server/agents";
import { missingKeys, ndjsonResponse, resolveKeys } from "@/lib/server/llm";
import { readJson } from "@/lib/server/request";
import { bad, blocksOf, str, topicOf } from "@/lib/server/validate";

export const maxDuration = 120;

/**
 * Q&A agent: answers from the report first (and says which blocks to
 * highlight), else searches the web. Streams progress, then the result, as NDJSON.
 */
export async function POST(req: Request) {
  const body = await readJson<{ topic?: unknown; question?: unknown; blocks?: unknown }>(req, 600_000);
  if (body instanceof Response) return body;
  const topic = topicOf(body.topic);
  const question = str(body.question, 1000);
  const blocks = blocksOf(body.blocks);
  if (!topic || !question || !blocks) return bad("Missing the question or the report.");
  const keys = resolveKeys(req);
  const missing = missingKeys(keys, false);
  if (missing) return missing;

  return ndjsonResponse(async (emit) => {
    const { result, usage } = await runAsk({
      geminiKey: keys.gemini!,
      tavilyKey: keys.tavily,
      topic,
      question,
      blocks,
      emit,
      signal: req.signal,
    });
    emit({ type: "result", data: result });
    emit({ type: "done", usage, stopReason: null });
  });
}
