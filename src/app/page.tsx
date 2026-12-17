"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type Depth = "quick" | "standard" | "deep";
type Phase = "idle" | "running" | "done" | "error";

type LogItem = { id: number; kind: "SYS" | "FIND" | "READ" | "ERR" | "DONE"; text: string };
type Source = { title: string; url: string };
type Stats = { input: number; output: number; searches: number; fetches: number; elapsedMs: number };
type Saved = { id: string; topic: string; depth: Depth; report: string; sources: Source[]; at: number };

const KEY_STORE = "dig.apiKey";
const HISTORY_STORE = "dig.history";

const EXAMPLES = [
  "Is nuclear power cheaper than solar + storage in 2026?",
  "What does the latest research say about intermittent fasting?",
  "Compare the top open-source vector databases",
  "How are countries regulating AI agents right now?",
];

const DEPTHS: { id: Depth; name: string; hint: string }[] = [
  { id: "quick", name: "QUICK", hint: "~3 searches · 1 min" },
  { id: "standard", name: "STANDARD", hint: "~6 searches · 2 min" },
  { id: "deep", name: "DEEP", hint: "~10 searches · 4 min" },
];

const TAG_COLORS: Record<LogItem["kind"], string> = {
  SYS: "var(--white)",
  FIND: "var(--yellow)",
  READ: "var(--blue)",
  ERR: "var(--red)",
  DONE: "var(--green)",
};

function host(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";
}

export default function Home() {
  const [topic, setTopic] = useState("");
  const [depth, setDepth] = useState<Depth>("standard");
  const [phase, setPhase] = useState<Phase>("idle");
  const [log, setLog] = useState<LogItem[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [report, setReport] = useState("");
  const [thinking, setThinking] = useState("");
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [serverKey, setServerKey] = useState<boolean | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [history, setHistory] = useState<Saved[]>([]);
  const [copied, setCopied] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const logId = useRef(0);
  const logEnd = useRef<HTMLDivElement>(null);
  const startedAt = useRef(0);

  // localStorage only exists in the browser, so it is read after hydration.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setApiKey(localStorage.getItem(KEY_STORE) ?? "");
    try {
      setHistory(JSON.parse(localStorage.getItem(HISTORY_STORE) ?? "[]"));
    } catch {}
    fetch("/api/research")
      .then((r) => r.json())
      .then((d) => setServerKey(Boolean(d.serverKey)))
      .catch(() => setServerKey(false));
  }, []);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: "nearest" });
  }, [log]);

  useEffect(() => {
    if (phase !== "running") return;
    const t = setInterval(() => setElapsed(Date.now() - startedAt.current), 250);
    return () => clearInterval(t);
  }, [phase]);

  const addLog = useCallback((kind: LogItem["kind"], text: string) => {
    setLog((l) => [...l, { id: ++logId.current, kind, text }]);
  }, []);

  const saveKey = (k: string) => {
    setApiKey(k);
    if (k) localStorage.setItem(KEY_STORE, k);
    else localStorage.removeItem(KEY_STORE);
  };

  const needsKey = serverKey === false && !apiKey;

  async function run(e?: React.FormEvent) {
    e?.preventDefault();
    const t = topic.trim();
    if (t.length < 3 || phase === "running") return;
    if (needsKey) {
      setShowSettings(true);
      return;
    }

    setPhase("running");
    setLog([]);
    setSources([]);
    setReport("");
    setThinking("");
    setStats(null);
    setError("");
    setElapsed(0);
    startedAt.current = Date.now();

    const ac = new AbortController();
    abortRef.current = ac;

    let finalReport = "";
    const found: Source[] = [];
    let failed = false;

    try {
      const res = await fetch("/api/research", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { "x-user-api-key": apiKey } : {}),
        },
        body: JSON.stringify({ topic: t, depth }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || `Request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          switch (ev.type) {
            case "status":
              addLog("SYS", ev.text);
              break;
            case "thinking":
              setThinking((s) => (s + ev.text).slice(-1200));
              break;
            case "search":
              addLog("FIND", ev.query);
              break;
            case "fetch":
              addLog("READ", ev.url);
              break;
            case "source":
              found.push({ title: ev.title, url: ev.url });
              setSources((s) => [...s, { title: ev.title, url: ev.url }]);
              break;
            case "text":
              finalReport += ev.text;
              setReport((r) => r + ev.text);
              break;
            case "done":
              setStats({ ...ev.usage, elapsedMs: ev.elapsedMs });
              addLog("DONE", `Report ready in ${(ev.elapsedMs / 1000).toFixed(0)}s`);
              break;
            case "error":
              failed = true;
              setError(ev.message);
              addLog("ERR", ev.message);
              break;
          }
        }
      }
    } catch (err) {
      failed = true;
      const msg =
        err instanceof DOMException && err.name === "AbortError"
          ? "Stopped by you."
          : err instanceof Error
            ? err.message
            : "Something went wrong.";
      setError(msg);
      addLog("ERR", msg);
    } finally {
      abortRef.current = null;
      setPhase(failed && !finalReport ? "error" : "done");
      if (finalReport.trim()) {
        const entry: Saved = {
          id: String(Date.now()),
          topic: t,
          depth,
          report: finalReport,
          sources: found,
          at: Date.now(),
        };
        setHistory((h) => {
          const next = [entry, ...h].slice(0, 12);
          localStorage.setItem(HISTORY_STORE, JSON.stringify(next));
          return next;
        });
      }
    }
  }

  function stop() {
    abortRef.current?.abort();
  }

  function openSaved(s: Saved) {
    setTopic(s.topic);
    setDepth(s.depth);
    setReport(s.report);
    setSources(s.sources);
    setLog([{ id: ++logId.current, kind: "SYS", text: `Loaded saved report from ${new Date(s.at).toLocaleString()}` }]);
    setStats(null);
    setThinking("");
    setError("");
    setPhase("done");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function deleteSaved(id: string) {
    setHistory((h) => {
      const next = h.filter((x) => x.id !== id);
      localStorage.setItem(HISTORY_STORE, JSON.stringify(next));
      return next;
    });
  }

  async function copy() {
    await navigator.clipboard.writeText(report);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  }

  function download() {
    const blob = new Blob([report], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slug(topic)}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const running = phase === "running";
  const showWork = phase !== "idle";
  const marquee = "SEARCH ▲ READ ▲ COMPARE ▲ CITE ▲ REPORT ▲ NO FLUFF ▲ SOURCES OR IT DIDN'T HAPPEN ▲ ";

  return (
    <main className="min-h-screen pb-16">
      {/* marquee */}
      <div className="marquee font-mono text-sm font-bold no-print" aria-hidden>
        <div className="marquee-track">{marquee.repeat(8)}</div>
      </div>

      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        {/* header */}
        <header className="flex flex-wrap items-end justify-between gap-4 pt-8 pb-6 no-print">
          <div>
            <h1 className="font-display text-[64px] leading-[0.85] sm:text-[110px]">
              DIG<span style={{ color: "var(--pink)" }}>.</span>
            </h1>
            <p className="mt-3 max-w-xl font-mono text-sm font-bold uppercase">
              An AI research agent. Give it a question → it searches the web, reads the sources,
              compares them and writes you a cited report.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="label" style={{ background: serverKey || apiKey ? "var(--green)" : "var(--red)", color: "var(--ink)", border: "2px solid var(--ink)" }}>
              {serverKey === null ? "…" : serverKey || apiKey ? "● KEY READY" : "● NO KEY"}
            </span>
            <button className="btn btn-yellow" onClick={() => setShowSettings(true)}>
              ⚙ Settings
            </button>
          </div>
        </header>

        {/* query */}
        <form onSubmit={run} className="box p-5 sm:p-7 no-print" style={{ background: "var(--white)" }}>
          <div className="mb-3 flex items-center justify-between">
            <span className="label">01 / Your question</span>
            <span className="font-mono text-xs font-bold">{topic.length}/500</span>
          </div>
          <textarea
            className="input font-mono"
            rows={3}
            maxLength={500}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) run();
            }}
            placeholder="What do you want to know? e.g. Are solid-state batteries ready for mass-market EVs?"
            disabled={running}
          />
          <div className="mt-3 flex flex-wrap gap-2">
            {EXAMPLES.map((ex) => (
              <button type="button" key={ex} className="chip" onClick={() => setTopic(ex)} disabled={running}>
                ↳ {ex}
              </button>
            ))}
          </div>

          <div className="mt-6 flex flex-wrap items-end justify-between gap-5">
            <div>
              <span className="label mb-2">02 / Depth</span>
              <div className="mt-2 flex border-[3px] border-black" role="radiogroup">
                {DEPTHS.map((d, i) => (
                  <button
                    type="button"
                    key={d.id}
                    role="radio"
                    aria-checked={depth === d.id}
                    disabled={running}
                    onClick={() => setDepth(d.id)}
                    className="px-4 py-2 text-left font-mono"
                    style={{
                      background: depth === d.id ? "var(--ink)" : "var(--white)",
                      color: depth === d.id ? "var(--yellow)" : "var(--ink)",
                      borderLeft: i ? "3px solid var(--ink)" : undefined,
                    }}
                  >
                    <div className="text-sm font-extrabold">{d.name}</div>
                    <div className="text-[11px] opacity-80">{d.hint}</div>
                  </button>
                ))}
              </div>
            </div>
            {running ? (
              <button type="button" className="btn btn-big btn-ink" onClick={stop}>
                ■ Stop
              </button>
            ) : (
              <button type="submit" className="btn btn-big btn-pink" disabled={topic.trim().length < 3}>
                Dig in →
              </button>
            )}
          </div>
        </form>

        {/* progress bar */}
        {running && <div className="stripes mt-6 h-4 border-[3px] border-black no-print" />}

        {/* workspace */}
        {showWork && (
          <section className="mt-8 grid gap-8 lg:grid-cols-[380px_1fr]">
            {/* left column */}
            <aside className="flex flex-col gap-8 no-print">
              <div className="box">
                <div className="flex items-center justify-between border-b-[3px] border-black px-4 py-3" style={{ background: "var(--yellow)" }}>
                  <span className="font-display text-lg">AGENT LOG</span>
                  <span className="font-mono text-sm font-bold">
                    {running ? `${(elapsed / 1000).toFixed(0)}s` : stats ? `${(stats.elapsedMs / 1000).toFixed(0)}s` : ""}
                  </span>
                </div>
                <div className="scroll-thin max-h-[340px] overflow-y-auto">
                  {log.length === 0 && <div className="p-4 font-mono text-sm blink">Booting agent</div>}
                  {log.map((l) => (
                    <div key={l.id} className="log-row">
                      <div className="log-tag" style={{ background: TAG_COLORS[l.kind], color: l.kind === "READ" ? "var(--white)" : "var(--ink)" }}>
                        {l.kind}
                      </div>
                      <div className="log-text">{l.text}</div>
                    </div>
                  ))}
                  <div ref={logEnd} />
                </div>
              </div>

              {(running || thinking) && (
                <div className="box" style={{ background: "var(--ink)", color: "var(--green)" }}>
                  <div className="border-b-[3px] px-4 py-2 font-mono text-xs font-bold uppercase" style={{ borderColor: "var(--green)" }}>
                    &gt; agent thinking
                  </div>
                  <p className={`p-4 font-mono text-xs leading-relaxed ${running ? "blink" : ""}`}>
                    {thinking ? "…" + thinking.slice(-480) : "planning research strategy"}
                  </p>
                </div>
              )}

              <div className="box">
                <div className="flex items-center justify-between border-b-[3px] border-black px-4 py-3" style={{ background: "var(--blue)", color: "var(--white)" }}>
                  <span className="font-display text-lg">SOURCES</span>
                  <span className="font-mono text-sm font-bold">{sources.length}</span>
                </div>
                <ol className="scroll-thin max-h-[420px] overflow-y-auto">
                  {sources.length === 0 && <li className="p-4 font-mono text-sm opacity-70">Nothing yet.</li>}
                  {sources.map((s, i) => (
                    <li key={s.url} className="border-b-2 border-black last:border-b-0">
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className="flex gap-3 p-3 hover:bg-[var(--yellow)]">
                        <span className="font-mono text-xs font-extrabold">{String(i + 1).padStart(2, "0")}</span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-bold">{s.title}</span>
                          <span className="block truncate font-mono text-[11px] opacity-70">{host(s.url)}</span>
                        </span>
                      </a>
                    </li>
                  ))}
                </ol>
              </div>
            </aside>

            {/* report */}
            <article className="box min-w-0 self-start">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b-[3px] border-black px-5 py-3 no-print" style={{ background: "var(--pink)" }}>
                <span className="font-display text-lg">REPORT</span>
                <div className="flex gap-2">
                  <button className="btn py-1.5 text-xs" onClick={copy} disabled={!report || running}>
                    {copied ? "Copied!" : "Copy MD"}
                  </button>
                  <button className="btn py-1.5 text-xs" onClick={download} disabled={!report || running}>
                    ↓ .md
                  </button>
                  <button className="btn py-1.5 text-xs" onClick={() => window.print()} disabled={!report || running}>
                    Print / PDF
                  </button>
                </div>
              </div>

              <div className="p-5 sm:p-8">
                {error && (
                  <div className="mb-5 border-[3px] border-black p-4 font-mono text-sm font-bold" style={{ background: "var(--red)", color: "var(--white)" }}>
                    ✖ {error}
                  </div>
                )}
                {report ? (
                  <div className={`report ${running ? "blink" : ""}`}>
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        a: ({ href, children }) => (
                          <a href={href} target="_blank" rel="noopener noreferrer">
                            {children}
                          </a>
                        ),
                      }}
                    >
                      {report}
                    </ReactMarkdown>
                  </div>
                ) : running ? (
                  <div className="py-16 text-center">
                    <div className="font-display text-4xl sm:text-6xl">DIGGING…</div>
                    <p className="mt-4 font-mono text-sm font-bold uppercase">
                      The agent is researching. The report streams in here once it has read enough.
                    </p>
                    <div className="mt-8 grid grid-cols-3 gap-3 font-mono text-xs font-bold">
                      <Stat label="searches" value={log.filter((l) => l.kind === "FIND").length} />
                      <Stat label="pages read" value={log.filter((l) => l.kind === "READ").length} />
                      <Stat label="sources" value={sources.length} />
                    </div>
                  </div>
                ) : (
                  !error && <p className="font-mono text-sm">No report.</p>
                )}
              </div>

              {stats && (
                <div className="grid grid-cols-2 border-t-[3px] border-black font-mono text-xs font-bold sm:grid-cols-4 no-print">
                  <Cell label="time" value={`${(stats.elapsedMs / 1000).toFixed(0)}s`} />
                  <Cell label="searches" value={stats.searches} />
                  <Cell label="pages read" value={stats.fetches} />
                  <Cell label="tokens" value={(stats.input + stats.output).toLocaleString()} />
                </div>
              )}
            </article>
          </section>
        )}

        {/* how it works (idle) */}
        {phase === "idle" && (
          <section className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4 no-print">
            {[
              ["01", "PLAN", "Breaks your question into search angles.", "var(--yellow)"],
              ["02", "SEARCH", "Runs live web searches from several directions.", "var(--pink)"],
              ["03", "READ", "Opens the best pages and reads them in full.", "var(--blue)"],
              ["04", "REPORT", "Compares sources and writes a cited report.", "var(--green)"],
            ].map(([n, t, d, c]) => (
              <div key={n} className="box p-5" style={{ background: c, color: c === "var(--blue)" ? "var(--white)" : "var(--ink)" }}>
                <div className="font-mono text-sm font-bold">{n}</div>
                <div className="font-display mt-1 text-3xl">{t}</div>
                <p className="mt-2 text-sm font-semibold">{d}</p>
              </div>
            ))}
          </section>
        )}

        {/* history */}
        {history.length > 0 && (
          <section className="mt-12 no-print">
            <span className="label" style={{ fontSize: 14 }}>Past digs · saved in this browser</span>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {history.map((h) => (
                <div key={h.id} className="box flex flex-col p-4">
                  <button className="text-left" onClick={() => openSaved(h)}>
                    <div className="font-mono text-[11px] font-bold uppercase opacity-70">
                      {new Date(h.at).toLocaleDateString()} · {h.depth} · {h.sources.length} sources
                    </div>
                    <div className="mt-1 line-clamp-2 font-bold hover:underline">{h.topic}</div>
                  </button>
                  <div className="mt-3 flex gap-2">
                    <button className="btn py-1 text-xs" onClick={() => openSaved(h)}>Open</button>
                    <button className="btn py-1 text-xs" onClick={() => deleteSaved(h.id)}>Delete</button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <footer className="mt-16 border-t-[3px] border-black pt-4 font-mono text-xs font-bold uppercase no-print">
          DIG · research agent · web search + web fetch · reports can be wrong — check the sources.
        </footer>
      </div>

      {/* settings modal */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setShowSettings(false)}>
          <div className="box w-full max-w-lg p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="font-display text-3xl">SETTINGS</h2>
              <button className="btn py-1 text-xs" onClick={() => setShowSettings(false)}>✕</button>
            </div>
            <p className="mt-4 text-sm">
              {serverKey
                ? "This server already has an API key, so this is optional. A key entered here is used instead."
                : "This deployment has no server API key. Paste your own Anthropic API key to run the agent."}{" "}
              It is stored only in this browser&apos;s localStorage and sent only to this app&apos;s own API route.
            </p>
            <label className="mt-5 block font-mono text-xs font-bold uppercase">Anthropic API key</label>
            <input
              className="input mt-2 font-mono text-sm"
              type="password"
              autoComplete="off"
              placeholder="sk-ant-..."
              value={apiKey}
              onChange={(e) => saveKey(e.target.value.trim())}
            />
            <div className="mt-5 flex justify-between gap-3">
              <button className="btn" onClick={() => saveKey("")} disabled={!apiKey}>Clear key</button>
              <button className="btn btn-pink" onClick={() => setShowSettings(false)}>Done</button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="border-[3px] border-black p-3" style={{ background: "var(--paper)" }}>
      <div className="font-display text-3xl">{value}</div>
      <div className="uppercase">{label}</div>
    </div>
  );
}

function Cell({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="border-r-[3px] border-black px-4 py-3 last:border-r-0">
      <div className="uppercase opacity-70">{label}</div>
      <div className="text-lg">{value}</div>
    </div>
  );
}
