import { runFactChecker } from "@/lib/server/agents";
import { errorMessage, makeClient, noKeyResponse, readJson, resolveApiKey } from "@/lib/server/llm";
import { bad, notesOf, str } from "@/lib/server/validate";

export const maxDuration = 300;

/** Fact-checker agent: returns a verdict for every key finding as JSON. */
export async function POST(req: Request) {
  const body = await readJson<{ report?: unknown; notes?: unknown }>(req);
  if (body instanceof Response) return body;
  const report = str(body.report, 60_000);
  const notes = notesOf(body.notes);
  if (!report || !notes) return bad("Missing report or research notes.");
  const key = resolveApiKey(req);
  if (!key) return noKeyResponse();

  try {
    return Response.json(await runFactChecker({ client: makeClient(key), report, notes }));
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 502 });
  }
}
