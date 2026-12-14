import { invoke, isTauri } from "@tauri-apps/api/core";

const entries = new Map<string, unknown>();
const touched = new Set<string>();
const listeners = new Set<() => void>();
let ready = false;
let loadError = false;
export const fileStateReady = () => ready;
export const fileStateLoadError = () => loadError;

function hydrate(values: Iterable<[string, unknown]>) {
  for (const [key, value] of values) {
    if (!touched.has(key)) entries.set(key, value);
  }
  ready = true;
  for (const listener of listeners) listener();
}

if (isTauri()) {
  void invoke<Record<string, unknown>>("load_workspace_file_state").then(
    (values) => hydrate(Object.entries(values)),
    () => {
      loadError = true;
      hydrate([]);
    },
  );
} else {
  const values: [string, unknown][] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !/^armetiq:(file-|workspace-files:)/.test(key)) continue;
      const raw = localStorage.getItem(key);
      if (raw !== null) values.push([key, JSON.parse(raw)]);
    }
  } catch {
    // The local browser preview can still edit without recovery.
  }
  hydrate(values);
}

export function subscribeFileState(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function fileStorageEntries() {
  return [...entries];
}

export function readFileStorage<T>(key: string, fallback: T): T {
  return entries.has(key) ? (entries.get(key) as T) : fallback;
}

type Write = { value: unknown; resolve: (success: boolean) => void };
const queued = new Map<string, Write>();
const running = new Map<string, Promise<void>>();
const failed = new Set<string>();
export async function flushFileStorage() {
  while (running.size) await Promise.all(running.values());
  return !failed.size;
}

async function drain(key: string) {
  let change = queued.get(key);
  while (change) {
    queued.delete(key);
    try {
      if (isTauri()) {
        await invoke("write_workspace_file_state", {
          key,
          value: change.value ?? null,
        });
      } else if (change.value === undefined) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, JSON.stringify(change.value));
      }
      failed.delete(key);
      change.resolve(true);
    } catch {
      failed.add(key);
      change.resolve(false);
    }
    change = queued.get(key);
  }
}

export function writeFileStorage(
  key: string,
  value: unknown,
): Promise<boolean> {
  if (!ready) touched.add(key);
  if (value === undefined) entries.delete(key);
  else entries.set(key, value);
  return new Promise((resolve) => {
    queued.get(key)?.resolve(true);
    queued.set(key, { value, resolve });
    if (!running.has(key))
      running.set(
        key,
        Promise.resolve().then(async () => {
          do {
            await drain(key);
          } while (queued.has(key));
          running.delete(key);
        }),
      );
  });
}
