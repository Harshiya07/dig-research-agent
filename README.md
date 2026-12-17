# DIG — multi-agent AI research

DIG is a team of AI agents that researches any question and writes a cited, fact-checked report. It runs entirely on **free** services.

**Live demo:** https://dig-research-agent.vercel.app

## What it does

1. **Planner agent** splits your question into 2–4 research angles and writes search queries for each.
2. **Researcher agents** (one per angle, all running in parallel) search the web, read the pages and write evidence notes with quotes and links.
3. **Writer agent** merges every researcher's notes into one report: TL;DR, key findings, a source comparison table, open questions and a source list.
4. **Fact-checker agent** checks every key finding against the evidence and grades it ✔ verified, ! weak or ✖ unsupported. The app turns the grades into a trust score.
5. **Follow-up chat** answers questions about the report. It can decide on its own to run a new web search (function calling) when the report is not enough.

Everything streams live to a brutalist UI: a diagram of the agent team, an agent log, the agents' thoughts, a growing source list and the report as it is written.

## Architecture

```
                         ┌─────────────── browser (orchestrator) ───────────────┐
question ─▶ /api/plan ─▶ plan ─▶ /api/research ×N (parallel) ─▶ /api/write ─▶ /api/verify ─▶ report + trust score
                                     │                                                         │
                                     └─ Tavily search + page text                    /api/chat (follow-ups,
                                                                                        can call web_search)
```

- Each agent is its own API route, so every request stays short (well inside Vercel's free-plan time limit) and the researchers run in parallel.
- Streaming routes send newline-delimited JSON (NDJSON) events: searches, pages read, sources, thoughts and text.
- Structured outputs: the planner and fact-checker return JSON that matches a Zod schema.
- Free-tier resilience: if a Gemini model is rate limited, the next free model is tried automatically.
- The trust score is computed in code from the verdicts, not by the model, so it is consistent.

| Folder | What is in it |
| --- | --- |
| `src/lib/server/agents.ts` | The five agents and their prompts |
| `src/lib/server/llm.ts` | Gemini calls (streaming, JSON, model fallback), error handling, NDJSON streaming |
| `src/lib/server/tavily.ts` | Web search |
| `src/app/api/*` | One API route per agent |
| `src/app/page.tsx` | The orchestrator: runs the agents in order and updates the UI |
| `src/components/*` | Agent graph, fact-check panel, chat, settings |

## Tech stack (all free)

- [Next.js](https://nextjs.org) + TypeScript + Tailwind CSS, hosted on Vercel's free Hobby plan
- [Google Gemini API](https://aistudio.google.com) free tier via `@google/genai`
- [Tavily](https://tavily.com) search API free plan (1,000 searches a month)
- `zod` for schemas, `react-markdown` + `remark-gfm` for rendering

## Run locally

1. Get two free keys, no credit card needed:
   - Gemini: https://aistudio.google.com/apikey
   - Tavily: https://app.tavily.com
2. Install and start:

```bash
npm install
cp .env.example .env.local   # put the two keys in it, or paste them in the app's Settings instead
npm run dev
```

Open http://localhost:3000.

## Deploy on Vercel

Import the repository in Vercel. Optionally add `GEMINI_API_KEY` and `TAVILY_API_KEY` as environment variables so visitors can use the demo without their own keys (they will share your free quota). Without them, each visitor pastes their own free keys in Settings.

## Limits

- Free tiers have daily and per-minute limits. A Standard run uses about 6 Gemini requests and 6 Tavily searches.
- On Gemini's free tier, Google may use prompts and responses to improve its products. Do not research private information.
- Reports can be wrong. Check the sources and the fact-check.
