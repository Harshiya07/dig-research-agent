import { DEPTH_SETTINGS, type BlockRef, type PageText, type Depth, type Plan, type ResearchNote } from "@/lib/types";

export function str(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim().length > 0 && v.length <= max ? v.trim() : null;
}

export function depthOf(v: unknown): Depth {
  return typeof v === "string" && v in DEPTH_SETTINGS ? (v as Depth) : "standard";
}

export function topicOf(v: unknown): string | null {
  const t = str(v, 500);
  return t && t.length >= 3 ? t : null;
}

export function notesOf(v: unknown): ResearchNote[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 6) return null;
  const out: ResearchNote[] = [];
  for (const n of v) {
    const id = str(n?.id, 10);
    const question = str(n?.question, 600);
    const notes = str(n?.notes, 40_000);
    if (!id || !question || !notes) return null;
    const sources = Array.isArray(n.sources)
      ? n.sources
          .filter((s: unknown) => typeof (s as { url?: unknown })?.url === "string")
          .slice(0, 50)
          .map((s: { title?: unknown; url: string }) => ({ title: String(s.title ?? s.url).slice(0, 300), url: s.url.slice(0, 2000) }))
      : [];
    out.push({ id, question, notes, sources });
  }
  return out;
}

export function planOf(v: unknown): Plan | null {
  const p = v as Partial<Plan> | null;
  const title = str(p?.title, 300);
  const approach = str(p?.approach, 2000) ?? "";
  if (!title || !Array.isArray(p?.subquestions)) return null;
  const subquestions = p.subquestions
    .slice(0, 6)
    .map((s) => ({
      id: str(s?.id, 10) ?? "",
      question: str(s?.question, 600) ?? "",
      angle: str(s?.angle, 80) ?? "",
      queries: Array.isArray(s?.queries) ? s.queries.filter((q) => typeof q === "string").slice(0, 3) : [],
    }))
    .filter((s) => s.id && s.question);
  return subquestions.length ? { title, approach, subquestions } : null;
}

export function blocksOf(v: unknown): BlockRef[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 400) return null;
  const out: BlockRef[] = [];
  for (const b of v) {
    const id = str(b?.id, 10);
    const text = typeof b?.text === "string" ? b.text.slice(0, 6000) : "";
    if (!id) return null;
    if (text.trim()) out.push({ id, text });
  }
  return out.length ? out : null;
}

export function pagesOf(v: unknown): PageText[] {
  if (!Array.isArray(v)) return [];
  return v
    .slice(0, 80)
    .filter((p) => typeof p?.url === "string" && typeof p?.text === "string")
    .map((p) => ({ title: String(p.title ?? p.url).slice(0, 300), url: p.url.slice(0, 2000), text: p.text.slice(0, 8000) }));
}

export function bad(message: string): Response {
  return Response.json({ error: message }, { status: 400 });
}
