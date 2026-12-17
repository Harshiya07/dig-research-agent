import type { StreamEvent } from "@/lib/types";

export type KeyName = "gemini" | "tavily";
export type StoredKeys = Record<KeyName, string>;

const KEY_STORE: Record<KeyName, string> = { gemini: "dig.geminiKey", tavily: "dig.tavilyKey" };

/** Keys the user pasted in Settings. They live only in this browser's localStorage. */
export function getStoredKeys(): StoredKeys {
  if (typeof window === "undefined") return { gemini: "", tavily: "" };
  return {
    gemini: localStorage.getItem(KEY_STORE.gemini) ?? "",
    tavily: localStorage.getItem(KEY_STORE.tavily) ?? "",
  };
}

export function setStoredKey(name: KeyName, key: string) {
  if (key) localStorage.setItem(KEY_STORE[name], key);
  else localStorage.removeItem(KEY_STORE[name]);
}

function headers(): HeadersInit {
  const keys = getStoredKeys();
  return {
    "Content-Type": "application/json",
    ...(keys.gemini ? { "x-gemini-key": keys.gemini } : {}),
    ...(keys.tavily ? { "x-tavily-key": keys.tavily } : {}),
  };
}

async function failure(res: Response): Promise<Error> {
  const data = await res.json().catch(() => ({}));
  return new Error(data.error || `Request failed (${res.status})`);
}

/** POST JSON and get JSON back (planner, fact-checker). */
export async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: headers(), body: JSON.stringify(body), signal });
  if (!res.ok) throw await failure(res);
  return res.json();
}

/**
 * POST JSON and read a streamed NDJSON response (researchers, writer, chat),
 * calling onEvent for each event. Throws if the stream reports an error.
 */
export async function postStream(
  path: string,
  body: unknown,
  onEvent: (e: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(path, { method: "POST", headers: headers(), body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) throw await failure(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let error: string | null = null;

  const handle = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as StreamEvent;
    if (event.type === "error") error = event.message;
    onEvent(event);
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    lines.forEach(handle);
  }
  handle(buffer);
  if (error) throw new Error(error);
}
