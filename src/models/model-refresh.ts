import { useSyncExternalStore } from "react";

// One shared refresh, so every model picker can ask for fresh models on open.
// A refresher returns null when it can't run now, such as while a run is busy.
type Refresher = () => Promise<unknown> | null;
let refresher: Refresher | null = null;
let running: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Registers how to refresh models; returns a function that unregisters it. */
export function setModelRefresher(refresh: Refresher) {
  refresher = refresh;
  return () => {
    if (refresher === refresh) refresher = null;
  };
}

/** Starts a refresh unless one is already running. Failures keep the current list. */
export function refreshModelsInBackground() {
  const started = !running && refresher?.();
  if (!started) return;
  running = started
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      running = null;
      emit();
    });
  emit();
}

/**
 * Waits for a running refresh. The Pi engine takes one settings request at a
 * time, so other settings requests and prompts wait for it.
 */
export function afterModelRefresh(): Promise<void> {
  return running ?? Promise.resolve();
}

// Providers opens both the catalog and usage meter. Pi has one settings slot.
let providerRead = Promise.resolve();
export function queueProviderRead<T>(read: () => Promise<T>): Promise<T> {
  const result = providerRead.then(afterModelRefresh).then(read);
  providerRead = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function useModelsRefreshing(): boolean {
  return useSyncExternalStore(subscribe, () => running !== null);
}
