import type { StreamEvent } from "@/lib/types";

const KEY_STORE = "dig.apiKey";

export function getStoredKey(): string {
  return typeof window === "undefined" ? "" : (localStorage.getItem(KEY_STORE) ?? "");
}

export function setStoredKey(key: string) {
  if (key) localStorage.setItem(KEY_STORE, key);
  else localStorage.removeItem(KEY_STORE);
}

function headers(): HeadersInit {
  const key = getStoredKey();
  return { "Content-Type": "application/json", ...(key ? { "x-user-api-key": key } : {}) };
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
