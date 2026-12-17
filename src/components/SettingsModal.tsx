"use client";

import type { KeyName, StoredKeys } from "@/lib/client/api";

const FIELDS: { name: KeyName; label: string; placeholder: string; url: string; what: string }[] = [
  {
    name: "gemini",
    label: "Google Gemini API key",
    placeholder: "AQ.… or AIza…",
    url: "https://aistudio.google.com/apikey",
    what: "The AI model that plans, writes and fact-checks. Free in Google AI Studio, no card needed.",
  },
  {
    name: "tavily",
    label: "Tavily API key",
    placeholder: "tvly-...",
    url: "https://app.tavily.com",
    what: "Web search for the researchers. Free plan: 1,000 searches a month, no card needed.",
  },
];

export default function SettingsModal({
  serverKeys,
  keys,
  onKey,
  onClose,
}: {
  serverKeys: Record<KeyName, boolean> | null;
  keys: StoredKeys;
  onKey: (name: KeyName, value: string) => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="box max-h-[90vh] w-full max-w-lg overflow-y-auto p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="font-display text-3xl">SETTINGS</h2>
          <button className="btn py-1 text-xs" onClick={onClose} aria-label="Close settings">
            ✕
          </button>
        </div>
        <p className="mt-4 text-sm">
          DIG runs on two <strong>free</strong> services. Keys you paste here are stored only in this browser&apos;s
          localStorage and sent only to this app&apos;s own API routes.
        </p>

        {FIELDS.map((f) => (
          <div key={f.name} className="mt-5">
            <div className="flex items-center justify-between gap-2">
              <label className="font-mono text-xs font-bold uppercase" htmlFor={`key-${f.name}`}>
                {f.label}
              </label>
              {serverKeys?.[f.name] && (
                <span className="border-2 border-black px-1.5 font-mono text-[10px] font-bold" style={{ background: "var(--green)" }}>
                  SERVER HAS ONE · OPTIONAL
                </span>
              )}
            </div>
            <p className="mt-1 text-xs">
              {f.what}{" "}
              <a href={f.url} target="_blank" rel="noopener noreferrer" className="font-bold underline">
                Get a key ↗
              </a>
            </p>
            <input
              id={`key-${f.name}`}
              className="input mt-2 font-mono text-sm"
              type="password"
              autoComplete="off"
              placeholder={f.placeholder}
              value={keys[f.name]}
              onChange={(e) => onKey(f.name, e.target.value.trim())}
            />
          </div>
        ))}

        <div className="mt-6 flex justify-between gap-3">
          <button
            className="btn"
            onClick={() => {
              onKey("gemini", "");
              onKey("tavily", "");
            }}
            disabled={!keys.gemini && !keys.tavily}
          >
            Clear keys
          </button>
          <button className="btn btn-pink" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
