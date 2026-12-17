"use client";

import { useEffect, useRef, useState } from "react";
import Markdown from "@/components/Markdown";
import type { QA } from "@/lib/types";

const SUGGESTIONS = ["What is the main conclusion?", "What are the biggest risks?", "What happened in the last month?"];

type Props = {
  items: QA[];
  busy: boolean;
  onAsk: (question: string) => void;
  onStop: () => void;
  onShow: (qa: QA) => void;
  onAdd: (qa: QA, add: boolean) => void;
};

/**
 * Ask questions about the report. Answers found in the report can be shown
 * (highlighted) in the preview; answers from the web can be added to the report.
 */
export default function QAPanel({ items, busy, onAsk, onStop, onShow, onAdd }: Props) {
  const [input, setInput] = useState("");
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [items]);

  function submit(q: string) {
    const question = q.trim();
    if (!question || busy) return;
    setInput("");
    onAsk(question);
  }

  return (
    <div className="box">
      <div className="flex items-center justify-between border-b-[3px] border-black px-4 py-3" style={{ background: "var(--green)" }}>
        <span className="font-display text-lg">ASK THE REPORT</span>
        <span className="font-mono text-[11px] font-bold uppercase">report first · then web</span>
      </div>

      <div className="scroll-thin max-h-[520px] overflow-y-auto">
        {items.length === 0 && (
          <div className="p-4">
            <p className="font-mono text-xs font-bold">
              Ask anything about this topic. The answer is looked up in the report first and highlighted there. If the
              report does not cover it, the web is searched and you can add the answer to the report.
            </p>
            <div className="mt-3 flex flex-col gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" className="chip" onClick={() => submit(s)} disabled={busy}>
                  ↳ {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {items.map((qa) => (
          <div key={qa.id} className="border-b-[3px] border-black last:border-b-0">
            <div className="px-4 pt-3 font-mono text-xs font-extrabold uppercase">Q · {qa.question}</div>
            <div className="px-4 pt-2 pb-4">
              {qa.status === "working" && (
                <div className="blink font-mono text-xs font-bold">› {qa.progress ?? "Thinking"}…</div>
              )}
              {qa.status === "error" && (
                <div className="border-[3px] border-black p-2 font-mono text-xs font-bold" style={{ background: "var(--red)", color: "var(--white)" }}>
                  ✖ {qa.error}
                </div>
              )}
              {qa.result && (
                <>
                  <SourceTag source={qa.result.source} />
                  <div className="qa-answer mt-2 text-sm leading-relaxed">
                    <Markdown>{qa.result.answer}</Markdown>
                  </div>

                  {qa.result.source === "report" && (
                    <button type="button" className="btn mt-3 py-1 text-xs" onClick={() => onShow(qa)}>
                      ◎ Show in report
                    </button>
                  )}

                  {qa.result.source === "web" && (
                    <>
                      {!!qa.result.sources?.length && (
                        <ul className="mt-2 font-mono text-[11px]">
                          {qa.result.sources.map((s) => (
                            <li key={s.url} className="truncate">
                              ↗{" "}
                              <a href={s.url} target="_blank" rel="noopener noreferrer" className="underline">
                                {s.title}
                              </a>
                            </li>
                          ))}
                        </ul>
                      )}
                      {qa.added === undefined ? (
                        <div className="mt-3 border-[3px] border-black p-3" style={{ background: "var(--yellow)" }}>
                          <div className="font-mono text-xs font-extrabold uppercase">Add this to the report?</div>
                          <div className="mt-2 flex gap-2">
                            <button type="button" className="btn btn-ink py-1 text-xs" onClick={() => onAdd(qa, true)}>
                              Yes
                            </button>
                            <button type="button" className="btn py-1 text-xs" onClick={() => onAdd(qa, false)}>
                              No
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-3 font-mono text-xs font-bold">
                          {qa.added === "yes" ? (
                            <button type="button" className="underline" onClick={() => onShow(qa)}>
                              ✔ Added to the report under “Additional Findings”, show it
                            </button>
                          ) : (
                            "Not added to the report."
                          )}
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>

      <form
        className="flex gap-2 border-t-[3px] border-black p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit(input);
        }}
      >
        <input
          className="input min-w-0 flex-1 py-2 font-mono text-sm"
          value={input}
          maxLength={1000}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask a question about this topic…"
          disabled={busy}
        />
        {busy ? (
          <button
            key="stop"
            type="button"
            className="btn btn-ink"
            onClick={(e) => {
              e.preventDefault();
              onStop();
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
  );
}

function SourceTag({ source }: { source: "report" | "web" | "none" }) {
  const style =
    source === "report"
      ? { bg: "var(--yellow)", text: "◎ Found in the report · highlighted" }
      : source === "web"
        ? { bg: "var(--blue)", text: "🌐 Not in the report · answered from the web" }
        : { bg: "var(--paper)", text: "Not in the report" };
  return (
    <span
      className="inline-block border-2 border-black px-2 py-0.5 font-mono text-[10px] font-extrabold uppercase"
      style={{ background: style.bg, color: source === "web" ? "var(--white)" : "var(--ink)" }}
    >
      {style.text}
    </span>
  );
}
