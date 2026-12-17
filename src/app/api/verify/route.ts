import { runFactChecker } from "@/lib/server/agents";
import { errorMessage, missingKeys, resolveKeys } from "@/lib/server/llm";
import { readJson } from "@/lib/server/request";
import { bad, notesOf, pagesOf, str } from "@/lib/server/validate";

export const maxDuration = 120;

/** Fact-checker agent: checks the report's claims against the original pages and returns JSON. */
export async function POST(req: Request) {
  const body = await readJson<{ report?: unknown; notes?: unknown; pages?: unknown }>(req, 1_500_000);
  if (body instanceof Response) return body;
  const report = str(body.report, 60_000);
  const notes = notesOf(body.notes);
  const pages = pagesOf(body.pages);
  if (!report || !notes) return bad("Missing report or research notes.");
  const keys = resolveKeys(req);
  const missing = missingKeys(keys, false);
  if (missing) return missing;

  try {
    return Response.json(await runFactChecker({ apiKey: keys.gemini!, report, notes, pages, signal: req.signal }));
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 502 });
  }
}
