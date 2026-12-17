"use client";

export default function SettingsModal({
  serverKey,
  apiKey,
  onKey,
  onClose,
}: {
  serverKey: boolean | null;
  apiKey: string;
  onKey: (k: string) => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="box w-full max-w-lg p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="font-display text-3xl">SETTINGS</h2>
          <button className="btn py-1 text-xs" onClick={onClose} aria-label="Close settings">
            ✕
          </button>
        </div>
        <p className="mt-4 text-sm">
          {serverKey
            ? "This server already has an API key, so this is optional. A key entered here is used instead."
            : "This deployment has no server API key. Paste your own Anthropic API key to run the agents."}{" "}
          It is stored only in this browser&apos;s localStorage and sent only to this app&apos;s own API routes.
        </p>
        <label className="mt-5 block font-mono text-xs font-bold uppercase" htmlFor="api-key">
          Anthropic API key
        </label>
        <input
          id="api-key"
          className="input mt-2 font-mono text-sm"
          type="password"
          autoComplete="off"
          placeholder="sk-ant-..."
          value={apiKey}
          onChange={(e) => onKey(e.target.value.trim())}
        />
        <div className="mt-5 flex justify-between gap-3">
          <button className="btn" onClick={() => onKey("")} disabled={!apiKey}>
            Clear key
          </button>
          <button className="btn btn-pink" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
