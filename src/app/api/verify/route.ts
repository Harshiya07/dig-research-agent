import { runFactChecker } from "@/lib/server/agents";
import { errorMessage, missingKeys, resolveKeys } from "@/lib/server/llm";
import { readJson } from "@/lib/server/request";
import { bad, notesOf, str } from "@/lib/server/validate";

export const maxDuration = 120;

/** Fact-checker agent: returns a verdict for every key finding as JSON. */
export async function POST(req: Request) {
  const body = await readJson<{ report?: unknown; notes?: unknown }>(req);
  if (body instanceof Response) return body;
  const report = str(body.report, 60_000);
  const notes = notesOf(body.notes);
  if (!report || !notes) return bad("Missing report or research notes.");
  const keys = resolveKeys(req);
  const missing = missingKeys(keys, false);
  if (missing) return missing;

  try {
    return Response.json(await runFactChecker({ apiKey: keys.gemini!, report, notes, signal: req.signal }));
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 502 });
  }
}
