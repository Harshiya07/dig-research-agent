# DIG — multi-agent AI research

DIG is a team of AI agents that researches any question and writes a cited, fact-checked report. It runs entirely on **free** services.

**Live demo:** https://dig-research-agent.vercel.app

## What it does

1. **Planner agent** splits your topic into 3–5 research angles (background, statistics, challenges, solutions, current developments) and writes search queries for each.
2. **Researcher agents** (one per angle, all running in parallel) search the web (Tavily) and Wikipedia, read the pages and write evidence notes with quotes, statistics and links.
3. **Writer agent** turns the notes into an in-depth formal report: abstract, introduction, detailed explanation, statistics table, current developments, challenges, solutions, a block diagram, conclusion and references.
4. **Fact-checker agent** checks the report's key claims against the evidence and grades it ✔ verified, ! weak or ✖ unsupported. The app turns the grades into a trust score.
5. **Q&A agent** answers your questions. It searches the report first and highlights the paragraphs that contain the answer. If the report does not cover it, it searches the web, answers with sources and asks whether to add the answer to the report (as a new "Additional Findings" subsection).

The report is shown as a document preview and downloads as a **Word file (.docx)**: Times New Roman, 16 pt headings, 12 pt text, 1-inch margins, page numbers. The file is built in the browser with the open-source `docx` library.

Everything streams live to a brutalist UI: a diagram of the agent team, an agent log, the agents' thoughts, a growing source list and the report as it is written.

## Architecture

```
                         ┌─────────────── browser (orchestrator) ───────────────┐
question ─▶ /api/plan ─▶ plan ─▶ /api/research ×N (parallel) ─▶ /api/write ─▶ /api/verify ─▶ report + trust score
                                     │                                                         │
                                     └─ Tavily search + page text                   /api/ask (report first,
                                                                                       then web search)
```

- Each agent is its own API route, so every request stays short (well inside Vercel's free-plan time limit) and the researchers run in parallel.
- Streaming routes send newline-delimited JSON (NDJSON) events: searches, pages read, sources, thoughts and text.
- Structured outputs: the planner and fact-checker return JSON that matches a Zod schema.
- Free-tier resilience: if a Gemini model is rate limited, the next free model is tried automatically.
- The trust score is computed in code from the verdicts, not by the model, so it is consistent.

| Folder | What is in it |
| --- | --- |
| `src/lib/server/agents.ts` | The five agents and their prompts |
| `src/lib/client/blocks.ts` | Splits the report into blocks (for highlights) and adds Q&A answers to it |
| `src/lib/client/docx.ts` | Builds the formal Word file in the browser |
| `src/lib/client/diagram.ts` | Draws the block diagram (SVG in the preview, PNG in Word) |
| `src/lib/server/wikipedia.ts` | Free Wikipedia lookup for background |
| `src/lib/server/llm.ts` | Gemini calls (streaming, JSON, model fallback), error handling, NDJSON streaming |
| `src/lib/server/tavily.ts` | Web search |
| `src/app/api/*` | One API route per agent |
| `src/app/page.tsx` | The orchestrator: runs the agents in order and updates the UI |
| `src/components/*` | Agent graph, report preview, Q&A panel, fact-check panel, settings |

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
