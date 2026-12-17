import { runPlanner } from "@/lib/server/agents";
import { errorMessage, missingKeys, resolveKeys } from "@/lib/server/llm";
import { readJson } from "@/lib/server/request";
import { bad, depthOf, topicOf } from "@/lib/server/validate";

export const maxDuration = 60;

/** Planner agent: returns the research plan as JSON. */
export async function POST(req: Request) {
  const body = await readJson<{ topic?: unknown; depth?: unknown }>(req);
  if (body instanceof Response) return body;
  const topic = topicOf(body.topic);
  if (!topic) return bad("Topic must be 3-500 characters.");
  const keys = resolveKeys(req);
  const missing = missingKeys(keys, true);
  if (missing) return missing;

  try {
    return Response.json(await runPlanner({ apiKey: keys.gemini!, topic, depth: depthOf(body.depth), signal: req.signal }));
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 502 });
  }
}
