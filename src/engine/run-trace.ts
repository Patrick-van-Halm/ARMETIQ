import { desktopPreferences } from "../settings/desktop-preferences";
import { applyTraceEvent } from "./run-trace-events";
import {
  closeRun,
  elapsed,
  newTrace,
  point,
  startRun,
  type Trace,
} from "./run-trace-rows";
import {
  appendTrace,
  clearTraces,
  identifier,
  loadTraces,
  meta,
  type StoredTrace,
  type TraceEvent,
} from "./run-trace-store";

export { markTraceEngineStarting } from "./run-trace-events";
export type { TraceEvent } from "./run-trace-store";

const preferenceKey = "armetiq.run-trace.enabled";

const empty: readonly TraceEvent[] = [];

const listeners = new Set<() => void>();

const traces = new Map<string, Trace>();

const dirty = new Set<string>();

/** Row snapshots already appended to a session's telemetry file. */
const saved = new WeakSet<TraceEvent>();

let saving: Promise<void> = Promise.resolve();

/** Enqueue times of queued prompts, keyed by queue item ID. */
const queuedAt = new Map<string, number>();

let sessionIds: readonly string[] = [];

let saveTimer: ReturnType<typeof setTimeout> | undefined;

let loaded = false;

let loadGeneration = 0;

function notify() {
  sessionIds = [...traces.keys()].reverse();
  for (const listener of listeners) listener();
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!loaded || !dirty.size) return;
  const ids = [...dirty];
  dirty.clear();
  // One write at a time, so a row snapshot is never appended twice.
  saving = saving.then(() => flush(ids));
}

async function flush(ids: readonly string[]) {
  for (const id of ids) {
    const rows = traces.get(id)?.rows.filter((row) => !saved.has(row));
    if (!enabled || !rows?.length) continue;
    const written = await appendTrace(id, rows).catch(() => false);
    // Pi writes the session log after the first reply; keep rows until then.
    if (written) for (const row of rows) saved.add(row);
    else if (enabled && traces.has(id)) dirty.add(id);
  }
}

function scheduleSave() {
  saveTimer ??= setTimeout(save, 250);
}

/** Adds saved history ahead of anything recorded while it loaded. */
function merge(stored: readonly StoredTrace[]) {
  const live = new Map(traces);
  traces.clear();
  for (const { id, rows, updatedAt } of stored) {
    for (const row of rows) saved.add(row);
    const current = live.get(id);
    if (current) {
      const recorded = new Set(current.rows.map((row) => row.id));
      current.rows = [
        ...rows.filter((row) => !recorded.has(row.id)),
        ...current.rows,
      ];
    } else traces.set(id, newTrace(rows, updatedAt));
  }
  for (const [id, trace] of live) {
    traces.delete(id);
    traces.set(id, trace);
  }
  loaded = true;
  scheduleSave();
  notify();
}

function startLoading() {
  const generation = ++loadGeneration;
  loaded = false;
  void loadTraces()
    .catch(() => [])
    .then((stored) => {
      if (generation === loadGeneration && enabled) merge(stored);
    });
}

let enabled = false;

export function initializeTracePreference(): void {
  enabled = desktopPreferences.read(preferenceKey) === "true";
  if (enabled) startLoading();
  else loaded = true;
}

if (typeof window !== "undefined") window.addEventListener("pagehide", save);

export function getTraceSessions(): readonly string[] {
  return sessionIds;
}

export function getTraceEnabled(): boolean {
  return enabled;
}

export function setTraceEnabled(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  if (!next) {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    loadGeneration++;
    loaded = true;
    traces.clear();
    dirty.clear();
    queuedAt.clear();
    void clearTraces().catch(() => undefined);
  }
  desktopPreferences.write(preferenceKey, String(next));
  notify();
}

export function subscribeTrace(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTrace(sessionId: string): readonly TraceEvent[] {
  return traces.get(sessionId)?.rows ?? empty;
}

function updateTrace(sessionId: string, update: (trace: Trace) => void) {
  if (!enabled || !identifier(sessionId)) return;
  const now = Date.now();
  const trace = traces.get(sessionId) ?? newTrace(empty, now);
  const before = trace.rows;
  update(trace);
  if (before === trace.rows) return;
  trace.updatedAt = now;
  const moved = sessionIds[0] !== sessionId;
  traces.delete(sessionId);
  traces.set(sessionId, trace);
  dirty.add(sessionId);
  scheduleSave();
  if (moved) notify();
  else for (const listener of listeners) listener();
}

type PromptDetails = {
  source: string;
  queuedId?: string | undefined;
  images: number;
  chars: number;
};

function promptMeta({ source, queuedId, images, chars }: PromptDetails) {
  const enqueued = queuedId ? queuedAt.get(queuedId) : undefined;
  if (queuedId) queuedAt.delete(queuedId);
  return {
    source,
    images,
    promptChars: chars,
    ...(enqueued !== undefined && { queuedMs: elapsed(enqueued, Date.now()) }),
  };
}

/** Notes when a prompt joins the queue, to measure how long it waits. */
export function markTraceQueued(queuedId: string): void {
  if (enabled) queuedAt.set(queuedId, Date.now());
}

export function markTracePrompt(
  sessionId: string,
  details: PromptDetails,
): void {
  updateTrace(sessionId, (trace) => {
    const now = Date.now();
    if (trace.run) closeRun(trace, "aborted", now);
    startRun(trace, now, meta(promptMeta(details)));
  });
}

export function markTraceSteer(
  sessionId: string,
  details: PromptDetails,
): void {
  updateTrace(sessionId, (trace) => {
    point(trace, "Steering message sent", Date.now(), "completed", {
      ...promptMeta(details),
    });
  });
}

export function markTraceStop(sessionId: string): void {
  updateTrace(sessionId, (trace) => {
    if (!trace.run) return;
    const now = Date.now();
    trace.stopRequestedAt = now;
    point(trace, "Stop requested", now);
  });
}

export function recordTraceEvent(
  sessionId: string,
  event: Record<string, unknown>,
): void {
  updateTrace(sessionId, (trace) => applyTraceEvent(trace, event, Date.now()));
}
