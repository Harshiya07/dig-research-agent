"use client";

export type AgentStatus = "waiting" | "running" | "done" | "error";

export type AgentNode = {
  id: string;
  role: "planner" | "researcher" | "writer" | "checker";
  label: string;
  detail: string;
  status: AgentStatus;
  searches: number;
  fetches: number;
  sources: number;
};

const STATUS_TEXT: Record<AgentStatus, string> = {
  waiting: "WAITING",
  running: "WORKING",
  done: "DONE",
  error: "FAILED",
};

function Node({ a }: { a: AgentNode }) {
  const bg =
    a.status === "done" ? "var(--green)" : a.status === "error" ? "var(--red)" : "var(--white)";
  return (
    <div
      className={`relative border-[3px] border-black p-3 ${a.status === "waiting" ? "opacity-50" : ""}`}
      style={{
        background: bg,
        boxShadow: a.status === "waiting" ? "none" : "var(--shadow-sm)",
        borderStyle: a.status === "waiting" ? "dashed" : "solid",
      }}
    >
      {a.status === "running" && <div className="stripes absolute inset-x-0 top-0 h-2" />}
      <div className="flex items-center justify-between gap-2 font-mono text-[11px] font-extrabold">
        <span className="bg-black px-1.5 py-0.5 text-[var(--yellow)]">{a.id}</span>
        <span className={a.status === "running" ? "blink" : ""}>{STATUS_TEXT[a.status]}</span>
      </div>
      <div className="font-display mt-2 text-base leading-tight">{a.label}</div>
      {a.detail && <div className="mt-1 line-clamp-3 text-xs font-semibold">{a.detail}</div>}
      {a.role === "researcher" && a.status !== "waiting" && (
        <div className="mt-2 flex gap-3 font-mono text-[11px] font-bold">
          <span>{a.searches} search</span>
          <span>{a.fetches} read</span>
          <span>{a.sources} src</span>
        </div>
      )}
    </div>
  );
}

function Arrow() {
  return (
    <div className="font-display flex items-center justify-center text-3xl" aria-hidden>
      <span className="hidden lg:inline">→</span>
      <span className="lg:hidden">↓</span>
    </div>
  );
}

/** Live diagram of the agent team: planner → researchers (parallel) → writer → fact-checker. */
export default function AgentGraph({ agents }: { agents: AgentNode[] }) {
  const planner = agents.find((a) => a.role === "planner");
  const researchers = agents.filter((a) => a.role === "researcher");
  const writer = agents.find((a) => a.role === "writer");
  const checker = agents.find((a) => a.role === "checker");

  return (
    <div className="box p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <span className="label">Agent team · live</span>
        <span className="font-mono text-xs font-bold uppercase">
          plan → research in parallel → write → fact-check
        </span>
      </div>
      <div className="grid items-center gap-3 lg:grid-cols-[1fr_auto_1.4fr_auto_1fr_auto_1fr]">
        {planner && <Node a={planner} />}
        <Arrow />
        <div className="flex flex-col gap-3">
          {researchers.length ? (
            researchers.map((r) => <Node key={r.id} a={r} />)
          ) : (
            <div className="border-[3px] border-dashed border-black p-3 font-mono text-xs font-bold opacity-50">
              RESEARCHERS · spawned after planning
            </div>
          )}
        </div>
        <Arrow />
        {writer && <Node a={writer} />}
        <Arrow />
        {checker && <Node a={checker} />}
      </div>
    </div>
  );
}
