import { runPlanner } from "@/lib/server/agents";
import { errorMessage, makeClient, noKeyResponse, readJson, resolveApiKey } from "@/lib/server/llm";
import { bad, depthOf, topicOf } from "@/lib/server/validate";

export const maxDuration = 60;

/** Planner agent: returns the research plan as JSON. */
export async function POST(req: Request) {
  const body = await readJson<{ topic?: unknown; depth?: unknown }>(req);
  if (body instanceof Response) return body;
  const topic = topicOf(body.topic);
  if (!topic) return bad("Topic must be 3-500 characters.");
  const key = resolveApiKey(req);
  if (!key) return noKeyResponse();

  try {
    const result = await runPlanner(makeClient(key), topic, depthOf(body.depth));
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 502 });
  }
}
