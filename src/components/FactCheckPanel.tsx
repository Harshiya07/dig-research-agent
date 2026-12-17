"use client";

import type { FactCheck, Verdict } from "@/lib/types";

const VERDICT_STYLE: Record<Verdict, { bg: string; icon: string; text: string }> = {
  verified: { bg: "var(--green)", icon: "✔", text: "VERIFIED" },
  weak: { bg: "var(--yellow)", icon: "!", text: "WEAK" },
  unsupported: { bg: "var(--red)", icon: "✖", text: "UNSUPPORTED" },
};

function scoreColor(score: number) {
  return score >= 80 ? "var(--green)" : score >= 55 ? "var(--yellow)" : "var(--red)";
}

export function TrustBadge({ check }: { check: FactCheck }) {
  return (
    <div
      className="inline-flex items-center gap-2 border-[3px] border-black px-3 py-1 font-mono text-sm font-extrabold"
      style={{ background: scoreColor(check.score), boxShadow: "var(--shadow-sm)" }}
    >
      TRUST SCORE {check.score}%
    </div>
  );
}

/** Shows the fact-checker's verdict for each key claim. */
export default function FactCheckPanel({
  check,
  running,
  error,
}: {
  check: FactCheck | null;
  running: boolean;
  error: string;
}) {
  const counts = check
    ? (["verified", "weak", "unsupported"] as Verdict[]).map((v) => ({
        v,
        n: check.claims.filter((c) => c.verdict === v).length,
      }))
    : [];

  return (
    <section className="border-t-[3px] border-black">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3" style={{ background: "var(--ink)", color: "var(--white)" }}>
        <span className="font-display text-lg">FACT CHECK</span>
        <span className="font-mono text-xs font-bold uppercase">key claims vs. the evidence</span>
      </div>

      <div className="p-5 sm:p-6">
        {running && (
          <p className="blink font-mono text-sm font-bold">Fact-checker agent is checking the key claims against the sources</p>
        )}
        {error && !running && (
          <p className="border-[3px] border-black p-3 font-mono text-sm font-bold" style={{ background: "var(--red)", color: "var(--white)" }}>
            ✖ Fact-check failed: {error}
          </p>
        )}
        {check && (
          <>
            <div className="flex flex-wrap items-stretch gap-4">
              <div className="border-[3px] border-black px-5 py-3 text-center" style={{ background: scoreColor(check.score), boxShadow: "var(--shadow)" }}>
                <div className="font-display text-5xl leading-none">{check.score}%</div>
                <div className="mt-1 font-mono text-xs font-extrabold">TRUST SCORE</div>
              </div>
              <div className="flex flex-col justify-center gap-2">
                <div className="flex flex-wrap gap-2">
                  {counts.map(({ v, n }) => (
                    <span key={v} className="border-2 border-black px-2 py-0.5 font-mono text-xs font-extrabold" style={{ background: VERDICT_STYLE[v].bg }}>
                      {VERDICT_STYLE[v].icon} {n} {VERDICT_STYLE[v].text}
                    </span>
                  ))}
                </div>
                <p className="max-w-xl text-sm font-medium">{check.summary}</p>
              </div>
            </div>

            <ol className="mt-5 flex flex-col gap-3">
              {check.claims.map((c, i) => {
                const s = VERDICT_STYLE[c.verdict];
                return (
                  <li key={i} className="grid border-[3px] border-black sm:grid-cols-[130px_1fr]">
                    <div className="flex flex-row items-center gap-2 border-b-[3px] border-black p-3 font-mono text-xs font-extrabold sm:flex-col sm:items-start sm:border-r-[3px] sm:border-b-0" style={{ background: s.bg }}>
                      <span>CLAIM {c.finding}</span>
                      <span>
                        {s.icon} {s.text}
                      </span>
                    </div>
                    <div className="p-3">
                      <div className="font-bold">{c.claim}</div>
                      <div className="mt-1 text-sm">{c.reason}</div>
                      {c.quote && (
                        <blockquote className="mt-2 border-l-4 border-black pl-3 text-sm italic">“{c.quote}”</blockquote>
                      )}
                      {c.overruled && (
                        <div className="mt-2 inline-block border-2 border-black px-2 py-0.5 font-mono text-[11px] font-bold" style={{ background: "var(--yellow)" }}>
                          CODE CHECK: {c.overruled}
                        </div>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[11px] font-bold">
                        <span className="flex items-center gap-1">
                          CONFIDENCE
                          <span className="inline-block h-2.5 w-20 border-2 border-black bg-white">
                            <span className="block h-full bg-black" style={{ width: `${c.confidence}%` }} />
                          </span>
                          {c.confidence}%
                        </span>
                        {c.source_url && (
                          <a href={c.source_url} target="_blank" rel="noopener noreferrer" className="truncate underline">
                            ↗ source
                          </a>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>
    </section>
  );
}
