// A browser preference, not an authentication credential. A confirmed logout
// still blocks silent restore until someone explicitly signs in.
const KEY = "meperpos:session-intent";
const CHANGE_EVENT = "meperpos:session-intent-change";
let volatileIntent: string | undefined;

export function readSessionIntent(): string | null {
  if (typeof window === "undefined") return null;
  if (volatileIntent !== undefined) return volatileIntent;
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return "closed:storage-unavailable";
  }
}

export function isLogoutPending(intent: string | null): boolean {
  return intent?.startsWith("pending:") ?? false;
}

export function blocksSessionRestore(intent: string | null): boolean {
  return isLogoutPending(intent) || (intent?.startsWith("closed:") ?? false);
}

function writeIntent(intent: string): string {
  try {
    window.localStorage.setItem(KEY, intent);
    volatileIntent = undefined;
  } catch {
    volatileIntent = intent;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return intent;
}

function newIntent(kind: "pending" | "active"): string {
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  return `${kind}:${id}`;
}

export function beginSessionLogout(): string {
  return writeIntent(newIntent("pending"));
}

export function confirmSessionLogout(intent: string): void {
  if (readSessionIntent() === intent) writeIntent(`closed:${intent}`);
}

export function markExplicitSignIn(): void {
  writeIntent(newIntent("active"));
}

export function subscribeToPeerSessionIntent(onChange: () => void): () => void {
  const storage = (event: StorageEvent) => {
    if (event.key === KEY) onChange();
  };
  window.addEventListener("storage", storage);
  return () => window.removeEventListener("storage", storage);
}

export function subscribeToSessionIntent(onChange: () => void): () => void {
  const unsubscribe = subscribeToPeerSessionIntent(onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    unsubscribe();
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

let localTail: Promise<unknown> = Promise.resolve();

/** Hold the lock until the response's cookie writes have reached the browser. */
export async function runSessionRequest<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return await navigator.locks.request("meperpos:session-cookies", () => task());
  }
  // Fallback for clients without Web Locks: order changes within this tab.
  const result = localTail.then(task);
  localTail = result.catch(() => undefined);
  return result;
}
