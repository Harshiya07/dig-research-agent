"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AgentGraph, { type AgentNode } from "@/components/AgentGraph";
import FactCheckPanel, { TrustBadge } from "@/components/FactCheckPanel";
import QAPanel from "@/components/QAPanel";
import ReportPreview from "@/components/ReportPreview";
import SettingsModal from "@/components/SettingsModal";
import { getStoredKeys, postJson, postStream, setStoredKey, type KeyName, type StoredKeys } from "@/lib/client/api";
import { addToReport, splitBlocks } from "@/lib/client/blocks";
import {
  DEPTH_SETTINGS,
  type AskResult,
  type Depth,
  type FactCheck,
  type Plan,
  type QA,
  type ResearchNote,
  type Source,
  type SubQuestion,
  type Usage,
} from "@/lib/types";

type Phase = "idle" | "running" | "done" | "error";
type LogKind = "SYS" | "PLAN" | "FIND" | "READ" | "WRITE" | "CHECK" | "ERR" | "DONE";
type LogItem = { id: number; agent: string; kind: LogKind; text: string };
type Stats = Usage & { elapsedMs: number; agents: number };

type Saved = {
  id: string;
  topic: string;
  depth: Depth;
  plan: Plan;
  notes: ResearchNote[];
  report: string;
  check: FactCheck | null;
  qa?: QA[];
  sources: Source[];
  stats: Stats | null;
  at: number;
};

const HISTORY_STORE = "dig.history.v2";

const EXAMPLES = [
  "Is nuclear power cheaper than solar + storage in 2026?",
  "What does the latest research say about intermittent fasting?",
  "Compare the top open-source vector databases",
  "How are countries regulating AI agents right now?",
];

const TAG_COLORS: Record<LogKind, string> = {
  SYS: "var(--white)",
  PLAN: "var(--pink)",
  FIND: "var(--yellow)",
  READ: "var(--blue)",
  WRITE: "var(--pink)",
  CHECK: "var(--white)",
  ERR: "var(--red)",
  DONE: "var(--green)",
};

const BASE_AGENTS: AgentNode[] = [
  { id: "P", role: "planner", label: "PLANNER", detail: "Splits the question into research angles", status: "waiting", searches: 0, fetches: 0, sources: 0 },
  { id: "W", role: "writer", label: "WRITER", detail: "Merges all notes into one cited report", status: "waiting", searches: 0, fetches: 0, sources: 0 },
  { id: "C", role: "checker", label: "FACT-CHECKER", detail: "Checks every finding against the evidence", status: "waiting", searches: 0, fetches: 0, sources: 0 },
];

function researcherNode(sub: SubQuestion): AgentNode {
  return { id: sub.id, role: "researcher", label: sub.angle.toUpperCase() || "RESEARCHER", detail: sub.question, status: "running", searches: 0, fetches: 0, sources: 0 };
}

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

function addUsage(a: Usage, b: Usage) {
  a.input += b.input;
  a.output += b.output;
  a.searches += b.searches;
  a.fetches += b.fetches;
}

export default function Home() {
  const [topic, setTopic] = useState("");
  const [depth, setDepth] = useState<Depth>("standard");
  const [phase, setPhase] = useState<Phase>("idle");
  const [stage, setStage] = useState("");
  const [agents, setAgents] = useState<AgentNode[]>(BASE_AGENTS);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [log, setLog] = useState<LogItem[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [report, setReport] = useState("");
  const [thinking, setThinking] = useState<{ agent: string; text: string } | null>(null);
  const [check, setCheck] = useState<FactCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [qa, setQa] = useState<QA[]>([]);
  const [asking, setAsking] = useState(false);
  const [highlight, setHighlight] = useState<string[]>([]);
  const [addedIds, setAddedIds] = useState<string[]>([]);
  const [scrollTo, setScrollTo] = useState<{ id: string; n: number } | null>(null);
  const [reportAt, setReportAt] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState("");
  const [keys, setKeys] = useState<StoredKeys>({ gemini: "", tavily: "" });
  const [serverKeys, setServerKeys] = useState<Record<KeyName, boolean> | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [history, setHistory] = useState<Saved[]>([]);
  const [copied, setCopied] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [runTopic, setRunTopic] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const logId = useRef(0);
  const logEnd = useRef<HTMLDivElement>(null);
  const startedAt = useRef(0);
  const seenSources = useRef(new Set<string>());
  const thoughts = useRef<Record<string, string>>({});
  const savedId = useRef<string | null>(null);
  const askAbort = useRef<AbortController | null>(null);

  // localStorage only exists in the browser, so it is read after hydration.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setKeys(getStoredKeys());
    try {
      setHistory(JSON.parse(localStorage.getItem(HISTORY_STORE) ?? "[]"));
    } catch {}
    fetch("/api/config")
      .then((r) => r.json())
      .then((d) => setServerKeys({ gemini: Boolean(d.gemini), tavily: Boolean(d.tavily) }))
      .catch(() => setServerKeys({ gemini: false, tavily: false }));
  }, []);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: "nearest" });
  }, [log]);

  // Scroll the preview to a highlighted block once it has been rendered.
  useEffect(() => {
    if (scrollTo) document.getElementById(`block-${scrollTo.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [scrollTo]);

  useEffect(() => {
    if (phase !== "running") return;
    const t = setInterval(() => setElapsed(Date.now() - startedAt.current), 250);
    return () => clearInterval(t);
  }, [phase]);

  const addLog = useCallback((agent: string, kind: LogKind, text: string) => {
    setLog((l) => [...l, { id: ++logId.current, agent, kind, text }]);
  }, []);

  const updateAgent = useCallback((id: string, patch: Partial<AgentNode> | ((a: AgentNode) => Partial<AgentNode>)) => {
    setAgents((list) => list.map((a) => (a.id === id ? { ...a, ...(typeof patch === "function" ? patch(a) : patch) } : a)));
  }, []);

  const addSource = useCallback((s: Source) => {
    if (seenSources.current.has(s.url)) return false;
    seenSources.current.add(s.url);
    setSources((list) => [...list, s]);
    return true;
  }, []);

  const think = useCallback((agent: string, delta: string) => {
    const t = ((thoughts.current[agent] ?? "") + delta).slice(-800);
    thoughts.current[agent] = t;
    setThinking({ agent, text: t });
  }, []);

  /** Insert or update a report in browser history. */
  const persist = useCallback((entry: Partial<Saved> & { id: string }) => {
    setHistory((h) => {
      const existing = h.find((x) => x.id === entry.id);
      const merged = { ...(existing ?? {}), ...entry } as Saved;
      const next = [merged, ...h.filter((x) => x.id !== entry.id)].slice(0, 12);
      try {
        localStorage.setItem(HISTORY_STORE, JSON.stringify(next));
      } catch {
        // Storage full: keep the in-memory list anyway.
      }
      return next;
    });
  }, []);

  // Save the Q&A with the report once no question is still being answered.
  useEffect(() => {
    if (savedId.current && qa.every((x) => x.status !== "working")) persist({ id: savedId.current, qa });
  }, [qa, persist]);

  const saveKey = (name: KeyName, value: string) => {
    setKeys((k) => ({ ...k, [name]: value }));
    setStoredKey(name, value);
  };

  const keysReady = serverKeys !== null && (serverKeys.gemini || !!keys.gemini) && (serverKeys.tavily || !!keys.tavily);
  const needsKey = serverKeys !== null && !keysReady;

  /** One researcher agent: streams its progress and returns its notes. */
  async function research(t: string, sub: SubQuestion, total: Usage, signal: AbortSignal): Promise<ResearchNote> {
    let note: ResearchNote | null = null;
    try {
      await postStream(
        "/api/research",
        { topic: t, depth, sub },
        (e) => {
          switch (e.type) {
            case "search":
              addLog(sub.id, "FIND", e.query);
              updateAgent(sub.id, (a) => ({ searches: a.searches + 1 }));
              break;
            case "fetch":
              addLog(sub.id, "READ", e.url);
              updateAgent(sub.id, (a) => ({ fetches: a.fetches + 1 }));
              break;
            case "source":
              addSource({ title: e.title, url: e.url });
              updateAgent(sub.id, (a) => ({ sources: a.sources + 1 }));
              break;
            case "thinking":
              think(sub.id, e.text);
              break;
            case "status":
              addLog(sub.id, "SYS", e.text);
              break;
            case "result":
              note = e.data as ResearchNote;
              break;
            case "done":
              addUsage(total, e.usage);
              break;
          }
        },
        signal,
      );
      if (!note) throw new Error("No notes returned.");
      updateAgent(sub.id, { status: "done" });
      addLog(sub.id, "DONE", "Notes handed to the writer");
      return note;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed";
      updateAgent(sub.id, { status: "error" });
      addLog(sub.id, "ERR", msg);
      throw err;
    }
  }

  async function run(e?: React.FormEvent) {
    e?.preventDefault();
    const t = topic.trim();
    if (t.length < 3 || phase === "running") return;
    if (needsKey) {
      setShowSettings(true);
      return;
    }

    // Reset the workspace.
    setPhase("running");
    setRunTopic(t);
    setAgents(BASE_AGENTS.map((a) => (a.id === "P" ? { ...a, status: "running" } : a)));
    setPlan(null);
    setLog([]);
    setSources([]);
    setReport("");
    setThinking(null);
    setCheck(null);
    setCheckError("");
    setChecking(false);
    setQa([]);
    setHighlight([]);
    setAddedIds([]);
    setStats(null);
    setError("");
    setElapsed(0);
    seenSources.current = new Set();
    thoughts.current = {};
    startedAt.current = Date.now();
    savedId.current = null;
    setReportAt(startedAt.current);

    const ac = new AbortController();
    abortRef.current = ac;
    const total: Usage = { input: 0, output: 0, searches: 0, fetches: 0 };
    let agentCount = 1;
    const finish = (s: Partial<Stats> = {}) =>
      setStats({ ...total, elapsedMs: Date.now() - startedAt.current, agents: agentCount, ...s });

    try {
      // 1. PLANNER
      setStage("Planning");
      addLog("P", "PLAN", "Breaking the question into research angles");
      const planned = await postJson<{ plan: Plan; usage: Usage }>("/api/plan", { topic: t, depth }, ac.signal);
      addUsage(total, planned.usage);
      setPlan(planned.plan);
      updateAgent("P", { status: "done", detail: planned.plan.approach });
      planned.plan.subquestions.forEach((s) => addLog("P", "PLAN", `${s.id} → ${s.question}`));

      // 2. RESEARCHERS, all in parallel
      setStage("Researching");
      agentCount += planned.plan.subquestions.length;
      setAgents((list) => [...list, ...planned.plan.subquestions.map(researcherNode)]);
      const results = await Promise.allSettled(
        planned.plan.subquestions.map((sub) => research(t, sub, total, ac.signal)),
      );
      if (ac.signal.aborted) throw new DOMException("Stopped", "AbortError");
      const gathered = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      if (gathered.length === 0) {
        const first = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
        throw new Error(`All researchers failed. ${first?.reason?.message ?? ""}`.trim());
      }

      // 3. WRITER
      setStage("Writing");
      agentCount++;
      updateAgent("W", { status: "running" });
      addLog("W", "WRITE", `Writing the report from ${gathered.length} sets of notes`);
      let written = "";
      await postStream(
        "/api/write",
        { topic: t, plan: planned.plan, notes: gathered },
        (ev) => {
          if (ev.type === "text") {
            written += ev.text;
            setReport(written);
          } else if (ev.type === "thinking") think("W", ev.text);
          else if (ev.type === "status") addLog("W", "SYS", ev.text);
          else if (ev.type === "done") addUsage(total, ev.usage);
        },
        ac.signal,
      );
      if (!written.trim()) throw new Error("The writer returned an empty report.");
      updateAgent("W", { status: "done" });
      addLog("W", "DONE", "Report written");
      setThinking(null);

      const id = String(Date.now());
      savedId.current = id;
      const sourceList = [...seenSources.current].map((url) => ({ url, title: host(url) }));
      persist({ id, topic: t, depth, plan: planned.plan, notes: gathered, report: written, check: null, qa: [], sources: sourceList, stats: null, at: Date.now() });

      // 4. FACT-CHECKER (a failure here does not lose the report)
      setStage("Fact-checking");
      agentCount++;
      updateAgent("C", { status: "running" });
      setChecking(true);
      addLog("C", "CHECK", "Checking every key finding against the evidence");
      try {
        const verified = await postJson<{ check: FactCheck; usage: Usage }>("/api/verify", { report: written, notes: gathered }, ac.signal);
        addUsage(total, verified.usage);
        setCheck(verified.check);
        updateAgent("C", { status: "done", detail: `Trust score ${verified.check.score}%` });
        addLog("C", "DONE", `Trust score ${verified.check.score}% across ${verified.check.claims.length} findings`);
        persist({ id, check: verified.check });
      } catch (err) {
        if (ac.signal.aborted) throw err;
        const msg = err instanceof Error ? err.message : "Failed";
        setCheckError(msg);
        updateAgent("C", { status: "error" });
        addLog("C", "ERR", msg);
      } finally {
        setChecking(false);
      }

      finish();
      const finalStats = { ...total, elapsedMs: Date.now() - startedAt.current, agents: agentCount };
      persist({ id, stats: finalStats });
      addLog("SYS", "DONE", `Finished in ${(finalStats.elapsedMs / 1000).toFixed(0)}s`);
      setPhase("done");
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "AbortError" ? "Stopped by you." : err instanceof Error ? err.message : "Something went wrong.";
      setError(msg);
      addLog("SYS", "ERR", msg);
      setAgents((list) => list.map((a) => (a.status === "running" ? { ...a, status: "error" } : a)));
      setChecking(false);
      finish();
      setPhase(savedId.current ? "done" : "error");
    } finally {
      abortRef.current = null;
      setStage("");
    }
  }

  function openSaved(s: Saved) {
    setTopic(s.topic);
    setRunTopic(s.topic);
    setDepth(s.depth);
    setPlan(s.plan);
    setReport(s.report);
    setCheck(s.check);
    setCheckError("");
    setQa(s.qa ?? []);
    setHighlight([]);
    setAddedIds([]);
    setReportAt(s.at);
    setSources(s.sources ?? []);
    seenSources.current = new Set((s.sources ?? []).map((x) => x.url));
    setStats(s.stats);
    setThinking(null);
    setError("");
    setAgents([
      ...BASE_AGENTS.map((a) => ({ ...a, status: "done" as const })),
      ...s.plan.subquestions.map((q) => ({ ...researcherNode(q), status: "done" as const })),
    ]);
    setLog([{ id: ++logId.current, agent: "SYS", kind: "SYS", text: `Loaded saved report from ${new Date(s.at).toLocaleString()}` }]);
    savedId.current = s.id;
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

  const blocks = useMemo(() => splitBlocks(report), [report]);

  /** Highlight blocks in the preview and scroll to the first one. */
  function focusBlocks(ids: string[], kind: "answer" | "added") {
    if (!ids.length) return;
    if (kind === "answer") {
      setHighlight(ids);
      setAddedIds([]);
    } else {
      setAddedIds(ids);
      setHighlight([]);
    }
    setScrollTo((prev) => ({ id: ids[0], n: (prev?.n ?? 0) + 1 }));
  }

  function updateQa(id: string, patch: Partial<QA>) {
    setQa((list) => list.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  }

  /** Q&A agent: report first, then the web. */
  async function ask(question: string) {
    if (asking || !report) return;
    const id = String(Date.now());
    setQa((list) => [...list, { id, question, status: "working", progress: "Searching the report" }]);
    setAsking(true);
    const ac = new AbortController();
    askAbort.current = ac;
    let result = null as AskResult | null;
    try {
      await postStream(
        "/api/ask",
        { topic: runTopic, question, blocks: blocks.map((b) => ({ id: b.id, text: b.text })) },
        (e) => {
          if (e.type === "status") updateQa(id, { progress: e.text });
          else if (e.type === "search") updateQa(id, { progress: `Searching the web for “${e.query}”` });
          else if (e.type === "result") result = e.data as AskResult;
        },
        ac.signal,
      );
      if (!result) throw new Error("No answer came back.");
      updateQa(id, { status: "done", result, progress: undefined });
      if (result.source === "report") focusBlocks(result.blocks, "answer");
    } catch (err) {
      const msg = err instanceof Error && err.name === "AbortError" ? "Stopped." : err instanceof Error ? err.message : "Failed.";
      updateQa(id, { status: "error", error: msg });
    } finally {
      setAsking(false);
      askAbort.current = null;
    }
  }

  /** The user answered "Add this to the report?" for a web answer. */
  function addAnswer(item: QA, yes: boolean) {
    const r = item.result;
    if (!yes || !r?.addition || !r.heading) {
      updateQa(item.id, { added: "no" });
      return;
    }
    const next = addToReport(report, r.heading, r.addition, r.sources ?? []);
    const ids = splitBlocks(next.report)
      .filter((b) => b.start >= next.from && b.start < next.to)
      .map((b) => b.id);
    setReport(next.report);
    const newSources = (r.sources ?? []).filter((x) => addSource(x));
    updateQa(item.id, { added: "yes", addedBlocks: ids });
    focusBlocks(ids, "added");
    if (savedId.current) persist({ id: savedId.current, report: next.report, sources: [...sources, ...newSources] });
  }

  function showAnswer(item: QA) {
    if (item.result?.source === "report") focusBlocks(item.result.blocks, "answer");
    else if (item.addedBlocks) focusBlocks(item.addedBlocks, "added");
  }

  function saveFile(blob: Blob, name: string) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function downloadDocx() {
    setDownloading(true);
    try {
      const { buildDocx } = await import("@/lib/client/docx");
      const blob = await buildDocx(report, {
        topic: runTopic,
        date: new Date(reportAt),
        depth: depthName,
        sources: sources.length,
        trust: check?.score ?? null,
      });
      saveFile(blob, `${slug(runTopic)}.docx`);
    } catch (err) {
      setError(err instanceof Error ? `Could not build the Word file: ${err.message}` : "Could not build the Word file.");
    } finally {
      setDownloading(false);
    }
  }

  async function copy() {
    await navigator.clipboard.writeText(report);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  }

  const running = phase === "running";
  const writing = running && stage === "Writing";
  const depthName = depth[0].toUpperCase() + depth.slice(1);
  const docMeta = [
    (reportAt ? new Date(reportAt) : new Date(0)).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }),
    `${sources.length} sources`,
    `${depthName} depth`,
    check ? `fact-check trust score ${check.score}%` : null,
  ]
    .filter(Boolean)
    .join("  |  ");

  return (
    <main className="min-h-screen pb-16">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        {/* header */}
        <header className="flex flex-wrap items-end justify-between gap-4 pt-8 pb-6 no-print">
          <div>
            <h1 className="font-display text-[64px] leading-[0.85] sm:text-[110px]">
              DIG<span style={{ color: "var(--pink)" }}>.</span>
            </h1>
            <p className="mt-3 max-w-xl font-mono text-sm font-bold uppercase">
              A team of AI agents that researches any question: a planner splits it up, researchers search the web in
              parallel, a writer drafts a cited report and a fact-checker grades every claim.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span
              className="label"
              style={{ background: keysReady ? "var(--green)" : "var(--red)", color: "var(--ink)", border: "2px solid var(--ink)" }}
            >
              {serverKeys === null ? "…" : keysReady ? "● KEYS READY" : "● ADD FREE KEYS"}
            </span>
            <button className="btn btn-yellow" onClick={() => setShowSettings(true)}>
              ⚙ Settings
            </button>
          </div>
        </header>

        {/* query */}
        <form onSubmit={run} className="box p-5 sm:p-7 no-print">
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
              <span className="label">02 / Depth</span>
              <div className="mt-2 flex border-[3px] border-black" role="radiogroup" aria-label="Research depth">
                {(Object.keys(DEPTH_SETTINGS) as Depth[]).map((d, i) => (
                  <button
                    type="button"
                    key={d}
                    role="radio"
                    aria-checked={depth === d}
                    disabled={running}
                    onClick={() => setDepth(d)}
                    className="px-4 py-2 text-left font-mono"
                    style={{
                      background: depth === d ? "var(--ink)" : "var(--white)",
                      color: depth === d ? "var(--yellow)" : "var(--ink)",
                      borderLeft: i ? "3px solid var(--ink)" : undefined,
                    }}
                  >
                    <div className="text-sm font-extrabold">{DEPTH_SETTINGS[d].label}</div>
                    <div className="text-[11px] opacity-80">{DEPTH_SETTINGS[d].hint}</div>
                  </button>
                ))}
              </div>
            </div>
            {running ? (
              <button
                key="stop"
                type="button"
                className="btn btn-big btn-ink"
                onClick={(e) => {
                  // Without preventDefault, React can swap in the submit button during
                  // this click and the browser would treat it as "Dig in".
                  e.preventDefault();
                  abortRef.current?.abort();
                }}
              >
                ■ Stop
              </button>
            ) : (
              <button key="run" type="submit" className="btn btn-big btn-pink" disabled={topic.trim().length < 3}>
                Dig in →
              </button>
            )}
          </div>
        </form>

        {phase !== "idle" && (
          <>
            <div className="mt-8 no-print">
              <AgentGraph agents={agents} />
            </div>
            {running && (
              <div className="stripes mt-4 flex h-8 items-center border-[3px] border-black no-print">
                <span className="ml-3 bg-black px-2 font-mono text-xs font-extrabold text-[var(--yellow)]">
                  {stage.toUpperCase()} · {(elapsed / 1000).toFixed(0)}s
                </span>
              </div>
            )}

            <section className="mt-8 grid gap-8 lg:grid-cols-[380px_1fr]">
              {/* left column */}
              <aside className="flex min-w-0 flex-col gap-8 no-print">
                {report && phase === "done" && (
                  <QAPanel
                    items={qa}
                    busy={asking}
                    onAsk={ask}
                    onStop={() => askAbort.current?.abort()}
                    onShow={showAnswer}
                    onAdd={addAnswer}
                  />
                )}

                <div className="box">
                  <div className="flex items-center justify-between border-b-[3px] border-black px-4 py-3" style={{ background: "var(--yellow)" }}>
                    <span className="font-display text-lg">AGENT LOG</span>
                    <span className="font-mono text-sm font-bold">{log.length}</span>
                  </div>
                  <div className="scroll-thin max-h-[300px] overflow-y-auto">
                    {log.map((l) => (
                      <div key={l.id} className="log-row" style={{ gridTemplateColumns: "40px 58px 1fr" }}>
                        <div className="log-tag" style={{ background: "var(--ink)", color: "var(--yellow)" }}>
                          {l.agent === "SYS" ? "··" : l.agent}
                        </div>
                        <div className="log-tag" style={{ background: TAG_COLORS[l.kind], color: l.kind === "READ" || l.kind === "ERR" ? "var(--white)" : "var(--ink)" }}>
                          {l.kind}
                        </div>
                        <div className="log-text">{l.text}</div>
                      </div>
                    ))}
                    <div ref={logEnd} />
                  </div>
                </div>

                {running && (
                  <div className="box" style={{ background: "var(--ink)", color: "var(--green)" }}>
                    <div className="border-b-[3px] px-4 py-2 font-mono text-xs font-bold uppercase" style={{ borderColor: "var(--green)" }}>
                      &gt; {thinking ? `${thinking.agent} is thinking` : "agents thinking"}
                    </div>
                    <p className="blink p-4 font-mono text-xs leading-relaxed">
                      {thinking ? "…" + thinking.text.slice(-420) : "waiting for the first thoughts"}
                    </p>
                  </div>
                )}

                <div className="box">
                  <div className="flex items-center justify-between border-b-[3px] border-black px-4 py-3" style={{ background: "var(--blue)", color: "var(--white)" }}>
                    <span className="font-display text-lg">SOURCES</span>
                    <span className="font-mono text-sm font-bold">{sources.length}</span>
                  </div>
                  <ol className="scroll-thin max-h-[360px] overflow-y-auto">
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

              {/* report preview */}
              <article className="box min-w-0 self-start lg:sticky lg:top-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b-[3px] border-black px-5 py-3 no-print" style={{ background: "var(--pink)" }}>
                  <span className="font-display text-lg">REPORT PREVIEW</span>
                  <div className="flex flex-wrap gap-2">
                    <button className="btn btn-ink py-1.5 text-xs" onClick={downloadDocx} disabled={!report || writing || downloading}>
                      {downloading ? "Building…" : "↓ Word (.docx)"}
                    </button>
                    <button className="btn py-1.5 text-xs" onClick={copy} disabled={!report || writing}>
                      {copied ? "Copied!" : "Copy text"}
                    </button>
                    <button className="btn py-1.5 text-xs" onClick={() => window.print()} disabled={!report || writing}>
                      Print / PDF
                    </button>
                  </div>
                </div>

                {(error || check) && (
                  <div className="flex flex-col gap-3 border-b-[3px] border-black p-4 no-print">
                    {error && (
                      <div className="border-[3px] border-black p-3 font-mono text-sm font-bold" style={{ background: "var(--red)", color: "var(--white)" }}>
                        ✖ {error}
                      </div>
                    )}
                    {check && <TrustBadge check={check} />}
                  </div>
                )}

                {report ? (
                  <div className="doc-scroll scroll-thin max-h-[78vh] overflow-y-auto p-3 sm:p-6">
                    <ReportPreview
                      markdown={report}
                      topic={runTopic}
                      meta={docMeta}
                      highlight={highlight}
                      added={addedIds}
                      writing={writing}
                    />
                  </div>
                ) : running ? (
                  <div className="px-5 py-14 text-center">
                    <div className="font-display text-4xl sm:text-6xl">{stage.toUpperCase() || "DIGGING"}…</div>
                    {plan && (
                      <div className="mx-auto mt-6 max-w-xl text-left">
                        <div className="font-display text-xl">{plan.title}</div>
                        <p className="mt-1 text-sm">{plan.approach}</p>
                      </div>
                    )}
                    <div className="mt-8 grid grid-cols-3 gap-3 font-mono text-xs font-bold">
                      <Stat label="searches" value={log.filter((l) => l.kind === "FIND").length} />
                      <Stat label="pages read" value={log.filter((l) => l.kind === "READ").length} />
                      <Stat label="sources" value={sources.length} />
                    </div>
                  </div>
                ) : (
                  !error && <p className="p-5 font-mono text-sm">No report.</p>
                )}
              </article>
            </section>

            {report && !writing && (checking || check || checkError || stats) && (
              <section className="box mt-8 no-print">
                {(checking || check || checkError) && <FactCheckPanel check={check} running={checking} error={checkError} />}
                {stats && (
                  <div className="grid grid-cols-2 border-t-[3px] border-black font-mono text-xs font-bold sm:grid-cols-6">
                    <Cell label="time" value={`${(stats.elapsedMs / 1000).toFixed(0)}s`} />
                    <Cell label="agents" value={stats.agents} />
                    <Cell label="searches" value={stats.searches} />
                    <Cell label="pages read" value={stats.fetches} />
                    <Cell label="tokens" value={(stats.input + stats.output).toLocaleString()} />
                    <Cell label="cost" value="$0.00" />
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {phase === "idle" && (
          <section className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4 no-print">
            {[
              ["01", "PLAN", "A planner agent splits your question into research angles.", "var(--yellow)"],
              ["02", "RESEARCH", "One researcher agent per angle searches and reads the web, all in parallel.", "var(--pink)"],
              ["03", "WRITE", "A writer agent drafts a formal, cited report you can download as Word.", "var(--blue)"],
              ["04", "VERIFY + ASK", "A fact-checker grades every finding. Ask questions: report first, then the web.", "var(--green)"],
            ].map(([n, t, d, c]) => (
              <div key={n} className="box p-5" style={{ background: c, color: c === "var(--blue)" ? "var(--white)" : "var(--ink)" }}>
                <div className="font-mono text-sm font-bold">{n}</div>
                <div className="font-display mt-1 text-3xl">{t}</div>
                <p className="mt-2 text-sm font-semibold">{d}</p>
              </div>
            ))}
          </section>
        )}

        {history.length > 0 && (
          <section className="mt-12 no-print">
            <span className="label" style={{ fontSize: 14 }}>
              Past digs · saved in this browser
            </span>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {history.map((h) => (
                <div key={h.id} className="box flex flex-col p-4">
                  <button className="text-left" onClick={() => openSaved(h)} disabled={running}>
                    <div className="font-mono text-[11px] font-bold uppercase opacity-70">
                      {new Date(h.at).toLocaleDateString()} · {h.depth} · {h.sources?.length ?? 0} sources
                      {h.check ? ` · trust ${h.check.score}%` : ""}
                    </div>
                    <div className="mt-1 line-clamp-2 font-bold hover:underline">{h.topic}</div>
                  </button>
                  <div className="mt-3 flex gap-2">
                    <button className="btn py-1 text-xs" onClick={() => openSaved(h)} disabled={running}>
                      Open
                    </button>
                    <button className="btn py-1 text-xs" onClick={() => deleteSaved(h.id)}>
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <footer className="mt-16 border-t-[3px] border-black pt-4 font-mono text-xs font-bold uppercase no-print">
          DIG · multi-agent research on free Gemini + Tavily · reports can be wrong, so check the sources and the fact-check.
        </footer>
      </div>

      {showSettings && (
        <SettingsModal serverKeys={serverKeys} keys={keys} onKey={saveKey} onClose={() => setShowSettings(false)} />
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
    <div className="border-r-[3px] border-b-[3px] border-black px-4 py-3 sm:border-b-0 last:border-r-0">
      <div className="uppercase opacity-70">{label}</div>
      <div className="text-lg">{value}</div>
    </div>
  );
}
