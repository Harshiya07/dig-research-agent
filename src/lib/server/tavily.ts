import { UserFacingError } from "./llm";

export type SearchHit = { title: string; url: string; snippet: string; content: string };

/**
 * Web search through Tavily (free plan: 1,000 credits a month, one credit per
 * basic search). Returns the top results with the page text already extracted,
 * so the agents can read the pages without a separate scraping step.
 */
export async function webSearch(opts: {
  apiKey: string;
  query: string;
  maxResults: number;
  signal?: AbortSignal;
}): Promise<SearchHit[]> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
    body: JSON.stringify({
      query: opts.query,
      search_depth: "basic",
      max_results: opts.maxResults,
      include_raw_content: "text",
      include_answer: false,
    }),
    signal: opts.signal,
  });

  if (res.status === 401) throw new UserFacingError("Invalid Tavily API key.");
  if (res.status === 429) throw new UserFacingError("Tavily rate limit hit. Wait a minute and try again.");
  if (res.status === 432 || res.status === 433)
    throw new UserFacingError("Tavily free credits for this month are used up.");
  if (!res.ok) throw new UserFacingError(`Web search failed (${res.status}).`);

  const data = (await res.json()) as {
    results?: { title?: string; url?: string; content?: string; raw_content?: string | null }[];
  };
  return (data.results ?? [])
    .filter((r) => typeof r.url === "string")
    .map((r) => ({
      title: (r.title || r.url!).slice(0, 200),
      url: r.url!,
      snippet: (r.content ?? "").slice(0, 600),
      // Page text is trimmed to keep prompts small and inside free-tier limits.
      content: (r.raw_content || r.content || "").replace(/\s+/g, " ").slice(0, 3500),
    }));
}
