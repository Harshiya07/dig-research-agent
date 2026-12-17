# DIG — a multi-agent AI research assistant

Type a topic. A team of AI agents researches it on the web and writes an **in-depth, formal, cited report**, then fact-checks it against the original sources. You can read the report in a document preview, download it as a **Word file**, and ask questions about it.

**Live demo:** https://dig-research-agent.vercel.app

Built entirely on **free** services: Google Gemini (free tier), Tavily search (free plan), Wikipedia and Vercel (Hobby plan).

---

## Features

| | |
| --- | --- |
| **Multi-agent research** | A planner splits the topic into research angles; one researcher agent per angle searches the web and Wikipedia **in parallel**. |
| **In-depth formal report** | Abstract, introduction, detailed explanation, statistics table, current developments, challenges, solutions, a block diagram, conclusion and references. Every fact is cited inline. |
| **Block diagram** | The writer describes a diagram as JSON; the app draws it (SVG in the preview, PNG in the Word file). |
| **Fact-checking you can trust** | A separate agent checks 10–15 key claims against the *original web pages*. Its quotes are then verified by code, so the trust score cannot be inflated by the model. |
| **Word export** | A real `.docx`: Times New Roman, 16 pt headings, 12 pt text, 1-inch margins, tables, links, the diagram and page numbers. Built in the browser. |
| **Ask the report** | Questions are answered from the report first, and the paragraph containing the answer is **highlighted** in the preview. If the report does not cover it, the agent searches the web and asks whether to **add the answer to the report**. |
| **Live progress** | An agent graph shows each agent's status, searches, pages read and sources while the report streams in. |
| **History** | Past reports (with their Q&A) are saved in the browser. |

## How it works

```mermaid
flowchart LR
    T[Topic] --> P[Planner agent]
    P -->|3-5 angles| R1[Researcher 1]
    P --> R2[Researcher 2]
    P --> R3[Researcher ...]
    R1 & R2 & R3 -->|search| S[(Tavily web search<br/>+ Wikipedia)]
    R1 & R2 & R3 -->|evidence notes| W[Writer agent]
    W -->|report| C[Fact-checker agent]
    R1 & R2 & R3 -.->|original page text| C
    C --> V{{Code check<br/>of every quote}}
    V --> Out[Report + trust score]
    Out --> Q[Q&A agent:<br/>report first, then web]
    Out --> D[Word .docx export]
```

1. **Planner** (`/api/plan`) turns the topic into 3–5 sub-questions covering background, statistics, challenges, solutions and current developments, with search queries for each. It returns JSON that matches a Zod schema.
2. **Researchers** (`/api/research`, one request per angle, run in parallel with `Promise.allSettled`) search Tavily and Wikipedia, read the page text and write evidence notes: facts, statistics (marked `STAT:`), short quotes and source links.
3. **Writer** (`/api/write`) streams the formal report in Markdown using only facts from the notes.
4. **Fact-checker** (`/api/verify`) extracts the report's key claims (every statistic, plus important facts) and checks each against the original pages.
5. **Q&A** (`/api/ask`) answers follow-up questions, report first, then the web.

The browser is the orchestrator: it calls the agents in order and updates the UI. Each agent is its own API route, so every request stays short (well within Vercel's free-plan time limit) and the researchers truly run in parallel. Streaming routes send newline-delimited JSON (NDJSON) events: searches, pages read, sources, the agents' thoughts and text.

### Why the trust score is meaningful

A common flaw in AI fact-checking is that the model grades its own work against the same notes it wrote from, so everything comes back "verified". DIG avoids this in three ways:

1. **Independent evidence**: the checker sees the original page text, not the researchers' notes, so mistakes made while taking notes are caught.
2. **Quotes are verified by code**: for each claim, the model must copy the supporting sentence word for word. The code then checks that:
   - the quote really appears in a source page (otherwise the claim is downgraded to **unsupported**);
   - it is in the page the report cited (otherwise **weak**: wrong citation);
   - the claim's numbers appear in the quote (otherwise **weak**).
3. **Score computed in code**: verified = 1, weak = 0.5, unsupported = 0, averaged. The panel shows every claim, its quote, and any "code check" that overruled the model.

### Highlighting answers in the report

The report is split into blocks (headings, paragraphs, single list items, tables) with ids like `B12` using `remark-parse`. The Q&A agent receives the numbered blocks and returns the ids that contain the answer, which the preview highlights and scrolls to. Answers from the web are written as a formal subsection and inserted under **Additional Findings**, with their sources appended to the references.

### Free-tier resilience

- Each agent tries a list of free Gemini models. On a rate limit (429), an unavailable model, or no response within 30 seconds, it switches to the next model, and after a short pause tries the list again.
- The SDK's own retries are turned off, because they could wait up to a minute on a rate limit.
- Researchers start on a different model than the planner and writer, so the work is spread over two free quotas.

## Tech stack

- [Next.js 16](https://nextjs.org) (App Router), React 19, TypeScript, Tailwind CSS 4, a brutalist UI
- [Google Gemini API](https://aistudio.google.com) via `@google/genai`: streaming, structured JSON output, model fallback
- [Tavily](https://tavily.com) search API and the [Wikipedia API](https://www.mediawiki.org/wiki/API:Main_page)
- [`docx`](https://docx.js.org) for the Word file, `react-markdown` + `remark-gfm` + `remark-parse` for Markdown, `zod` for schemas
- Hosted on [Vercel](https://vercel.com)

## Project structure

```
src/
├── app/
│   ├── page.tsx                 # Orchestrator and UI: runs the agents, Q&A, downloads, history
│   ├── layout.tsx, globals.css  # Fonts, brutalist theme, document-preview styles
│   └── api/
│       ├── plan/route.ts        # Planner agent
│       ├── research/route.ts    # Researcher agent (one call per angle, NDJSON stream)
│       ├── write/route.ts       # Writer agent (NDJSON stream)
│       ├── verify/route.ts      # Fact-checker agent
│       ├── ask/route.ts         # Q&A agent
│       └── config/route.ts      # Says whether the server has its own API keys
├── components/
│   ├── AgentGraph.tsx           # Live diagram of the agent team
│   ├── ReportPreview.tsx        # Document preview with highlightable blocks
│   ├── QAPanel.tsx              # Ask the report
│   ├── FactCheckPanel.tsx       # Trust score and per-claim verdicts
│   ├── SettingsModal.tsx        # Paste your own free API keys
│   └── Markdown.tsx
└── lib/
    ├── types.ts                 # Shared types and depth settings
    ├── server/
    │   ├── agents.ts            # All agent prompts and logic, fact-check audit
    │   ├── llm.ts               # Gemini calls, model fallback, timeouts, NDJSON helper
    │   ├── tavily.ts            # Web search
    │   ├── wikipedia.ts         # Background articles
    │   ├── validate.ts          # Input validation for every route
    │   └── request.ts           # JSON body size limits
    └── client/
        ├── api.ts               # Fetch helpers, stream reader, stored keys
        ├── blocks.ts            # Split report into blocks; add Q&A answers to it
        ├── diagram.ts           # Block diagram: SVG and PNG
        └── docx.ts              # Word export
```

## Getting started

**Requirements:** Node.js 20.9 or newer.

1. Get two free API keys (no credit card needed):
   - Gemini: https://aistudio.google.com/apikey
   - Tavily: https://app.tavily.com
2. Install and run:

   ```bash
   git clone https://github.com/Harshiya07/dig-research-agent.git
   cd dig-research-agent
   npm install
   cp .env.example .env.local   # add your keys here, or paste them in the app's Settings
   npm run dev
   ```

3. Open http://localhost:3000, enter a topic and press **Dig in →**.

Keys can come from either place:
- **`.env.local`** (`GEMINI_API_KEY`, `TAVILY_API_KEY`): used by the server for every visitor.
- **Settings in the app**: stored only in your browser and sent with each request.

## Deploy on Vercel

1. Import the repository at https://vercel.com/new.
2. Optional: add `GEMINI_API_KEY` and `TAVILY_API_KEY` under **Settings → Environment Variables**, so visitors can use the app without their own keys (they will share your free quota).
3. Deploy.

## API routes

| Route | Method | Returns | What it does |
| --- | --- | --- | --- |
| `/api/plan` | POST | JSON | Topic → title, approach and sub-questions with search queries |
| `/api/research` | POST | NDJSON stream | One sub-question → searches, sources, notes and page text |
| `/api/write` | POST | NDJSON stream | Notes → formal Markdown report |
| `/api/verify` | POST | JSON | Report + source pages → claims, verdicts, quotes, trust score |
| `/api/ask` | POST | NDJSON stream | Question + report blocks → answer, blocks to highlight or a web answer |
| `/api/config` | GET | JSON | Whether the server has its own keys |

## Limits

- **Free quotas:** a Standard report uses about 7 Gemini requests and 8 Tavily searches. Tavily's free plan has 1,000 searches a month.
- **Privacy:** on Gemini's free tier, Google may use prompts and responses to improve its products. Do not research private information.
- **Accuracy:** reports are only as good as the sources found. The fact-check shows how well the report matches its sources, not whether the sources themselves are right.

## Ideas for the future

- Rank sources by credibility and prefer official or academic ones
- Re-run the fact-check after answers are added to the report
- PDF export and more diagram types
- Save reports to a database and share them by link
