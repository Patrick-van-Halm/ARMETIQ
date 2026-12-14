import {
  label,
  meta,
  type TraceEvent,
  type TraceMeta,
} from "./run-trace-store";

export type Finished = Exclude<TraceEvent["status"], "running">;

export type Trace = {
  rows: readonly TraceEvent[];
  engineId?: string | undefined;
  run?: TraceEvent | undefined;
  attempt?: TraceEvent | undefined;
  attemptStartKnown?: boolean | undefined;
  compaction?: TraceEvent | undefined;
  turnStartedAt?: number | undefined;
  thinkingStartedAt?: number | undefined;
  toolCallStartedAt?: number | undefined;
  stopRequestedAt?: number | undefined;
  lastModelStatus?: Finished | undefined;
  workers: Map<string, TraceEvent>;
  workerTools: Map<string, TraceEvent>;
  tools: Map<string, TraceEvent>;
  toolUpdates: Map<string, number>;
  updatedAt: number;
};

const errorPatterns = [
  ["aborted", /abort|cancel/],
  ["context_overflow", /context|too long|maximum.*tokens?|overflow/],
  ["rate_limit", /rate.?limit|\b429\b|too many requests|quota/],
  ["overloaded", /overload|\b529\b|\b503\b|capacity|unavailable/],
  ["auth", /\b40[13]\b|unauthori|forbidden|api key|auth/],
  ["timeout", /timeout|timed out/],
  ["network", /network|econn|enotfound|socket|fetch failed|terminated/],
  ["server", /\b5\d\d\b|internal server|bad gateway/],
  ["invalid_request", /\b400\b|invalid/],
] as const;

/** Classifies an error message without storing its text. */
export function errorCategory(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return;
  const text = value.toLowerCase();
  return (
    errorPatterns.find(([, pattern]) => pattern.test(text))?.[0] ?? "other"
  );
}

export function newTrace(
  rows: readonly TraceEvent[],
  updatedAt: number,
): Trace {
  return {
    rows,
    workers: new Map(),
    workerTools: new Map(),
    tools: new Map(),
    toolUpdates: new Map(),
    updatedAt,
  };
}

export function add(trace: Trace, fields: Omit<TraceEvent, "id">): TraceEvent {
  const row = {
    engineId: trace.engineId,
    runId: trace.run?.id,
    ...fields,
    id: crypto.randomUUID(),
  };
  trace.rows = [...trace.rows, row];
  return row;
}

export function replace(
  trace: Trace,
  row: TraceEvent,
  fields: Partial<TraceEvent>,
): TraceEvent {
  const next = { ...row, ...fields };
  if (trace.rows.includes(row))
    trace.rows = trace.rows.map((item) => (item === row ? next : item));
  if (trace.run === row) trace.run = next;
  if (trace.attempt === row) trace.attempt = next;
  if (trace.compaction === row) trace.compaction = next;
  return next;
}

export function withMeta(
  trace: Trace,
  row: TraceEvent,
  values: Record<string, unknown>,
): TraceEvent {
  const added = meta(values);
  return added ? replace(trace, row, { meta: { ...row.meta, ...added } }) : row;
}

export function addMeta(
  trace: Trace,
  row: TraceEvent,
  key: string,
  amount: number,
) {
  const current = row.meta?.[key];
  return withMeta(trace, row, {
    [key]: (typeof current === "number" ? current : 0) + amount,
  });
}

export function elapsed(startedAt: number, now: number): number {
  return Math.max(0, now - startedAt);
}

export function finish(
  trace: Trace,
  row: TraceEvent,
  status: Finished,
  now: number,
  fields?: Partial<TraceEvent>,
) {
  return replace(trace, row, {
    status,
    durationMs: elapsed(row.startedAt, now),
    ...fields,
  });
}

export function closeRun(trace: Trace, status: Finished, now: number) {
  const interrupted = status === "error" ? "error" : "aborted";
  if (trace.attempt) finish(trace, trace.attempt, interrupted, now);
  for (const tool of trace.tools.values())
    finish(trace, tool, interrupted, now);
  if (trace.run) {
    const stop = trace.stopRequestedAt;
    const run = finish(trace, trace.run, status, now);
    if (stop !== undefined)
      withMeta(trace, run, {
        stoppedByUser: true,
        stopMs: elapsed(stop, now),
      });
  }
  trace.run = undefined;
  trace.attempt = undefined;
  trace.attemptStartKnown = undefined;
  trace.turnStartedAt = undefined;
  trace.thinkingStartedAt = undefined;
  trace.toolCallStartedAt = undefined;
  trace.stopRequestedAt = undefined;
  trace.lastModelStatus = undefined;
  trace.tools.clear();
  trace.workerTools.clear();
  trace.toolUpdates.clear();
}

export function startRun(trace: Trace, now: number, details?: TraceMeta) {
  trace.run = add(trace, {
    kind: "run",
    name: "Run",
    startedAt: now,
    status: "running",
    meta: details,
  });
}

export function point(
  trace: Trace,
  name: string,
  now: number,
  status: Finished = "completed",
  details?: Record<string, unknown>,
  durationMs?: number,
) {
  return add(trace, {
    kind: status === "error" ? "error" : "lifecycle",
    name,
    startedAt: now,
    status,
    durationMs,
    meta: meta(details),
  });
}

export function startModel(
  trace: Trace,
  message: Record<string, unknown> | undefined,
  now: number,
  missedStart = false,
): TraceEvent {
  const model = label(message?.model, true);
  const attempt = add(trace, {
    kind: "model",
    name: model ?? "Model",
    startedAt: trace.turnStartedAt ?? now,
    status: "running",
    provider: label(message?.provider),
    model,
  });
  trace.attempt = attempt;
  trace.attemptStartKnown = !missedStart || trace.turnStartedAt !== undefined;
  trace.turnStartedAt = undefined;
  trace.thinkingStartedAt = undefined;
  trace.toolCallStartedAt = undefined;
  return attempt;
}
