import { desktopPreferences } from "../settings/desktop-preferences";
import { record } from "./pi-events";
import type { SessionView } from "./pi-workspace-state";
import { applyTraceEvent, observeEngine } from "./run-trace-events";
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
  loadTraces,
  meta,
  type StoredTrace,
  type TraceEvent,
  uuid,
} from "./run-trace-store";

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

let traceGeneration = 0;

function notify() {
  sessionIds = [...traces.keys()].reverse();
  for (const listener of listeners) listener();
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!loaded || !dirty.size) return;
  const ids = [...dirty];
  const generation = traceGeneration;
  dirty.clear();
  // Serialize appends with each other and with clearing on opt-out.
  saving = saving.then(() => flush(ids, generation));
}

async function flush(ids: readonly string[], generation: number) {
  for (const id of ids) {
    if (generation !== traceGeneration) return;
    const rows = traces.get(id)?.rows.filter((row) => !saved.has(row));
    if (!rows?.length) continue;
    const written = await appendTrace(id, rows).catch(() => false);
    if (generation !== traceGeneration) return;
    if (written) for (const row of rows) saved.add(row);
    else {
      // Pi may create the session log without emitting another renderer event.
      dirty.add(id);
      scheduleSave(5_000);
    }
  }
}

function scheduleSave(delay = 250) {
  saveTimer ??= setTimeout(save, delay);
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
  const generation = ++traceGeneration;
  loaded = false;
  void loadTraces()
    .catch(() => [])
    .then((stored) => {
      if (generation === traceGeneration && enabled) merge(stored);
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

export async function setTraceEnabled(next: boolean): Promise<void> {
  if (enabled === next && next) return;
  enabled = next;
  let cleared: Promise<void> | undefined;
  if (!next) {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    traceGeneration++;
    loaded = true;
    traces.clear();
    dirty.clear();
    queuedAt.clear();
    cleared = saving.then(clearTraces);
    // Report failure to the settings action without poisoning the write queue.
    saving = cleared.catch(() => undefined);
  }
  desktopPreferences.write(preferenceKey, String(next));
  notify();
  await cleared;
}

export function subscribeTrace(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTrace(sessionId: string): readonly TraceEvent[] {
  return traces.get(sessionId)?.rows ?? empty;
}

function updateTrace(
  sessionId: string,
  update: (trace: Trace) => void,
  now = Date.now(),
) {
  if (!enabled || !uuid(sessionId)) return;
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
  return {
    source,
    images,
    promptChars: chars,
    ...(enqueued !== undefined && {
      clientQueueMs: elapsed(enqueued, performance.now()),
    }),
  };
}

/** Notes when a prompt joins the queue, to measure how long it waits. */
export function markTraceQueued(queuedId: string): void {
  if (enabled) queuedAt.set(queuedId, performance.now());
}

export function forgetTraceQueued(queuedId: string): void {
  queuedAt.delete(queuedId);
}

/** Restored and recalled items begin a new stay in the local queue. */
export function syncTraceQueue(before: SessionView, after: SessionView): void {
  if (!enabled || before.queue === after.queue) return;
  const previous = new Set(before.queue.map(({ id }) => id));
  const current = new Set(after.queue.map(({ id }) => id));
  for (const id of previous) if (!current.has(id)) forgetTraceQueued(id);
  for (const id of current) if (!previous.has(id)) markTraceQueued(id);
}

export function markTracePrompt(
  sessionId: string,
  details: PromptDetails,
): void {
  updateTrace(sessionId, (trace) => {
    const now = Date.now();
    if (trace.run) closeRun(trace, "aborted", now);
    startRun(trace, now, meta(promptMeta(details)));
    if (details.queuedId) forgetTraceQueued(details.queuedId);
  });
}

export function markTraceSteer(
  sessionId: string,
  details: PromptDetails,
): void {
  updateTrace(sessionId, (trace) => {
    point(
      trace,
      "Steering dispatch requested",
      Date.now(),
      "completed",
      promptMeta(details),
    );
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

function hasVisibleText(
  before: SessionView,
  after: SessionView,
  event: Record<string, unknown>,
) {
  if (event.type === "message_update" && before.blocks !== after.blocks) {
    const delta = record(event.assistantMessageEvent)?.delta;
    return typeof delta === "string" && Boolean(delta.trim());
  }
  if (event.type !== "message_end" || before.items.length >= after.items.length)
    return false;
  const item = after.items.at(-1);
  return (
    item?.kind === "message" &&
    item.role === "assistant" &&
    Boolean(item.text.trim())
  );
}

/** Timestamp the event's arrival, counting only text accepted by the transcript reducer. */
export function recordTraceViewEvent(
  before: SessionView,
  after: SessionView,
  event: Record<string, unknown>,
  engineId: unknown,
  receivedAt: number,
): void {
  if (!before.session) return;
  syncTraceQueue(before, after);
  updateTrace(
    before.session.id,
    (trace) => {
      observeEngine(trace, engineId, receivedAt);
      applyTraceEvent(
        trace,
        event,
        receivedAt,
        hasVisibleText(before, after, event),
        before.run && !after.run
          ? before.run.images?.length
            ? "error"
            : "completed"
          : undefined,
      );
    },
    receivedAt,
  );
}
