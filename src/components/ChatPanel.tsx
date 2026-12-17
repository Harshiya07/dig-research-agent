"use client";

import { useEffect, useRef, useState } from "react";
import { postStream } from "@/lib/client/api";
import type { ChatMessage, ResearchNote } from "@/lib/types";
import Markdown from "./Markdown";

const SUGGESTIONS = [
  "Explain the key findings like I'm new to this topic",
  "What is the strongest argument against the main conclusion?",
  "Which finding is least reliable, and why?",
  "Find anything newer than these sources",
];

/** Follow-up chat: ask questions about the finished report. */
export default function ChatPanel({
  topic,
  report,
  notes,
  messages,
  onMessages,
}: {
  topic: string;
  report: string;
  notes: ResearchNote[];
  messages: ChatMessage[];
  onMessages: (m: ChatMessage[]) => void;
}) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [messages]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput("");
    setError("");
    setStatus("");
    setBusy(true);

    const history: ChatMessage[] = [...messages, { role: "user", content: q }];
    let answer = "";
    onMessages([...history, { role: "assistant", content: "" }]);

    const ac = new AbortController();
    abortRef.current = ac;
    try {
      await postStream(
        "/api/chat",
        { topic, report, notes, history },
        (e) => {
          if (e.type === "text") {
            answer += e.text;
            onMessages([...history, { role: "assistant", content: answer }]);
          } else if (e.type === "search") {
            setStatus(`Searching: ${e.query}`);
          }
        },
        ac.signal,
      );
      if (!answer.trim()) throw new Error("No answer came back. Try again.");
    } catch (err) {
      const msg = err instanceof Error ? (err.name === "AbortError" ? "Stopped." : err.message) : "Failed.";
      setError(msg);
      // Drop the unanswered turn so the conversation stays valid.
      onMessages(answer.trim() ? [...history, { role: "assistant", content: answer }] : messages);
      if (!answer.trim()) setInput(q);
    } finally {
      setBusy(false);
      setStatus("");
      abortRef.current = null;
    }
  }

  return (
    <section className="border-t-[3px] border-black no-print">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3" style={{ background: "var(--yellow)" }}>
        <span className="font-display text-lg">ASK THE REPORT</span>
        <span className="font-mono text-xs font-bold uppercase">follow-up questions · cites sources</span>
      </div>

      <div className="flex flex-col gap-3 p-5 sm:p-6">
        {messages.length === 0 && (
          <div className="flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <button key={s} className="chip" onClick={() => send(s)} disabled={busy}>
                ↳ {s}
              </button>
            ))}
          </div>
        )}

        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="ml-auto max-w-[85%] border-[3px] border-black px-4 py-2 font-semibold" style={{ background: "var(--yellow)", boxShadow: "var(--shadow-sm)" }}>
              {m.content}
            </div>
          ) : (
            <div key={i} className="max-w-[95%] border-[3px] border-black bg-white px-4 py-3" style={{ boxShadow: "var(--shadow-sm)" }}>
              <div className="mb-1 font-mono text-[11px] font-extrabold">DIG AGENT</div>
              {m.content ? (
                <div className={`report text-[15px] ${busy && i === messages.length - 1 ? "blink" : ""}`}>
                  <Markdown>{m.content}</Markdown>
                </div>
              ) : (
                <div className="blink font-mono text-sm">{status || "Thinking"}</div>
              )}
            </div>
          ),
        )}
        <div ref={endRef} />

        {error && (
          <div className="border-[3px] border-black p-2 font-mono text-sm font-bold" style={{ background: "var(--red)", color: "var(--white)" }}>
            ✖ {error}
          </div>
        )}

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <input
            className="input font-mono text-sm"
            value={input}
            maxLength={2000}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask a follow-up question about this report…"
            disabled={busy}
          />
          {busy ? (
            <button
              key="stop"
              type="button"
              className="btn btn-ink"
              onClick={(e) => {
                e.preventDefault();
                abortRef.current?.abort();
              }}
            >
              Stop
            </button>
          ) : (
            <button key="ask" type="submit" className="btn btn-pink" disabled={!input.trim()}>
              Ask
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
