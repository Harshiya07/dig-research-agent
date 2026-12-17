import type { SearchHit } from "./tavily";

/**
 * Wikipedia lookup (free, no key). Gives each researcher a solid background
 * article next to the web results: definitions, history and how things work.
 * Returns the best matching article's plain text, or nothing on any failure.
 */
export async function wikiLookup(query: string, signal?: AbortSignal): Promise<SearchHit | null> {
  const api = "https://en.wikipedia.org/w/api.php";
  // Wikimedia asks automated clients to identify themselves.
  const headers = { "User-Agent": "DIG-research-agent/1.0 (https://dig-research-agent.vercel.app)" };
  try {
    const search = new URLSearchParams({ action: "query", list: "search", srsearch: query, srlimit: "1", format: "json", origin: "*" });
    const found = await fetch(`${api}?${search}`, { headers, signal });
    if (!found.ok) return null;
    const title: string | undefined = (await found.json())?.query?.search?.[0]?.title;
    if (!title) return null;

    const extract = new URLSearchParams({ action: "query", prop: "extracts", explaintext: "1", exsectionformat: "plain", titles: title, format: "json", origin: "*" });
    const page = await fetch(`${api}?${extract}`, { headers, signal });
    if (!page.ok) return null;
    const pages = (await page.json())?.query?.pages ?? {};
    const text: string = (Object.values(pages)[0] as { extract?: string } | undefined)?.extract ?? "";
    if (text.length < 200) return null;
    const content = text.replace(/\s+/g, " ").trim().slice(0, 6000);
    return {
      title: `${title} – Wikipedia`,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      snippet: content.slice(0, 200),
      content,
    };
  } catch {
    // Wikipedia is extra context: a failure must not stop the researcher.
    return null;
  }
}
