# DIG — AI research agent

DIG is an AI agent that researches a topic for you. Give it a question and it:

1. **Plans** the search angles
2. **Searches** the live web from several directions
3. **Reads** the most promising pages in full
4. **Compares** the sources (agreements, conflicts, credibility)
5. **Writes** a cited Markdown report with a TL;DR, key findings, a source comparison table, open questions and a source list

Everything streams live to a brutalist UI: an agent log of every search and page read, a running view of the agent's reasoning, a growing source list, and the report as it is written.

## Features

- Live web search and page reading with Anthropic's server-side `web_search` and `web_fetch` tools
- Three depth levels (quick / standard / deep) that set the search budget and reasoning effort
- Streaming NDJSON API, so you watch progress as it happens and can stop a run at any time
- Copy the report as Markdown, download it as `.md`, or print/save as PDF
- The last 12 reports are kept in your browser (localStorage)
- Bring-your-own-key: if the server has no API key, users paste their own key in Settings (it stays in their browser)

## Tech stack

- [Next.js](https://nextjs.org) (App Router) + TypeScript + Tailwind CSS
- [`@anthropic-ai/sdk`](https://www.npmjs.com/package/@anthropic-ai/sdk), Messages API with streaming, adaptive thinking and server tools
- `react-markdown` + `remark-gfm` for rendering reports

## How the agent works

`src/lib/agent.ts` sends one streaming request with the `web_search` and `web_fetch` tools enabled. Those tools run on Anthropic's servers, so the model decides on its own what to search, which pages to open and when it has enough to write. If a long turn pauses (`stop_reason: "pause_turn"`), the agent sends the turn back and the research continues. Stream events (searches, fetches, sources, reasoning summaries, report text) are forwarded to the browser as newline-delimited JSON by `src/app/api/research/route.ts`.

```
browser ──POST /api/research──▶ Next.js route ──stream──▶ Anthropic Messages API
   ▲                                  │                     (web_search, web_fetch)
   └────────── NDJSON events ◀────────┘
```

## Run locally

```bash
npm install
cp .env.example .env.local   # then put your key in it, or skip and paste a key in the app's Settings
npm run dev
```

Open http://localhost:3000.

## Deploy on Vercel

1. Import this repository in Vercel (framework preset: Next.js).
2. Optionally add an `ANTHROPIC_API_KEY` environment variable. If you add one, anyone with the URL can run research on your key. If you leave it out, each visitor uses their own key.
3. Deploy. The API route sets `maxDuration = 300` seconds for long research runs.

## Notes

- Web search is billed per search by Anthropic on top of tokens. "Deep" runs cost more.
- Reports can be wrong. Always check the linked sources.
