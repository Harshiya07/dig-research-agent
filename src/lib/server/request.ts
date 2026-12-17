/** Read and size-check a JSON body. Returns a 4xx Response on bad input. */
export async function readJson<T>(req: Request, maxBytes = 400_000): Promise<T | Response> {
  const raw = await req.text();
  if (raw.length > maxBytes) return Response.json({ error: "Request too large." }, { status: 413 });
  try {
    return JSON.parse(raw) as T;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
}
