import type { TraceEvent } from "../engine/run-trace";

export type SessionTrace = { id: string; events: readonly TraceEvent[] };

/** A run with the steps recorded during it, or a stretch of events between runs. */
export type TraceGroup = {
  key: string;
  sessionId: string;
  run: TraceEvent | undefined;
  steps: TraceEvent[];
  startedAt: number;
  spanMs: number;
};

const usageKeys = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "cost",
] as const;
type Usage = Partial<Record<(typeof usageKeys)[number], number>>;
const currency = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  maximumSignificantDigits: 3,
});

export function formatCost(cost: number) {
  return currency.format(cost);
}

const metaLabels: Record<string, string> = {
  firstTokenMs: "first update (legacy)",
  firstStreamUpdateMs: "first stream update",
  thinkingMs: "thinking",
  toolCallWritingMs: "writing tool calls",
  queuedMs: "queued (legacy)",
  clientQueueMs: "local queue before dispatch",
  workerQueueMs: "worker queue",
  workerLastProgressMs: "last progress after start",
  workerStatus: "worker status",
  stopMs: "stop took",
  delayMs: "delay",
  stoppedByUser: "stopped by user",
  errorCategory: "error",
  responseModel: "answered by",
  promptChars: "prompt chars",
  tokensBefore: "tokens before",
  tokensAfter: "tokens after",
  contextTokens: "context tokens",
  sessionTokens: "session tokens",
  intermediate: "intermediate reply",
};

/** e.g. "ACP session continued" or "new ACP session (request changed)". */
function formatContinuation(reason: string) {
  if (reason === "continued") return "ACP session continued";
  if (reason === "initial") return "new ACP session";
  return `new ACP session (${reason.replaceAll("-", " ")})`;
}

/** Formats recorded labels and numbers for display, e.g. "thinking 1.2 s". */
export function formatMeta(meta: TraceEvent["meta"]): string[] {
  if (!meta) return [];
  return Object.entries(meta)
    .filter(([key]) => key !== "durationMeasured")
    .map(([key, value]) => {
      const label =
        metaLabels[key] ??
        key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
      if (key === "continuation" && typeof value === "string")
        return formatContinuation(value);
      if (value === true) return label;
      if (typeof value === "number")
        return `${label} ${
          key.endsWith("Ms")
            ? formatDuration(value)
            : key.endsWith("Tokens") || key.startsWith("tokens")
              ? formatTokens(value)
              : number.format(value)
        }`;
      return `${label} ${value}`;
    });
}

// Every run records these; they add rows without adding information.
const routine = new Set(["Agent started", "Agent ended"]);
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatDuration(ms: number) {
  return ms < 1000
    ? `${number.format(Math.round(ms))} ms`
    : `${number.format(ms / 1000)} s`;
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export function ago(time: number, now: number) {
  const seconds = Math.round((time - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return relative.format(seconds, "second");
  if (abs < 3600) return relative.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return relative.format(Math.round(seconds / 3600), "hour");
  return relative.format(Math.round(seconds / 86_400), "day");
}

export function formatTokens(count: number) {
  return compact.format(count);
}

export function endOf(event: TraceEvent, now: number) {
  if (event.durationMs !== undefined) return event.startedAt + event.durationMs;
  return event.status === "running"
    ? Math.max(event.startedAt, now)
    : event.startedAt;
}

function finishGroup(group: TraceGroup, now: number) {
  const ends = [group.run, ...group.steps]
    .filter((event) => event !== undefined)
    .map((event) => endOf(event, now));
  group.spanMs = Math.max(1, Math.max(...ends) - group.startedAt);
}

export function groupRuns(
  sessions: readonly SessionTrace[],
  now: number,
): TraceGroup[] {
  const groups: TraceGroup[] = [];
  for (const { id, events } of sessions) {
    let current: TraceGroup | undefined;
    const byRunId = new Map<string, TraceGroup>();
    const ordered = [...events].sort((a, b) => a.startedAt - b.startedAt);
    for (const event of ordered) {
      if (event.kind === "run") {
        current = {
          key: event.id,
          sessionId: id,
          run: event,
          steps: [],
          startedAt: event.startedAt,
          spanMs: 1,
        };
        groups.push(current);
        byRunId.set(event.id, current);
        continue;
      }
      if (event.kind === "lifecycle" && routine.has(event.name)) continue;
      const parent = event.runId ? byRunId.get(event.runId) : undefined;
      if (parent) {
        parent.steps.push(event);
        continue;
      }
      // Pre-correlation telemetry grouped steps by time instead of ID.
      const inRun =
        !event.engineId &&
        !event.runId &&
        current?.run &&
        event.startedAt <= endOf(current.run, now);
      if (!current || (current.run && !inRun)) {
        current = {
          key: event.id,
          sessionId: id,
          run: undefined,
          steps: [],
          startedAt: event.startedAt,
          spanMs: 1,
        };
        groups.push(current);
      }
      current.steps.push(event);
    }
  }
  for (const group of groups) finishGroup(group, now);
  return groups.sort((a, b) => b.startedAt - a.startedAt);
}

export function groupUsage(groups: readonly TraceGroup[]): Usage {
  const total: Usage = {};
  for (const { steps } of groups)
    for (const step of steps) {
      if (!step.usage) continue;
      for (const key of usageKeys) {
        const count = step.usage[key];
        if (count !== undefined) total[key] = (total[key] ?? 0) + count;
      }
    }
  return total;
}

function median(values: readonly number[]) {
  if (!values.length) return;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export function summarize(groups: readonly TraceGroup[]) {
  const runs = groups.flatMap(({ run }) => (run ? [run] : []));
  const tools = groups.flatMap(({ steps }) =>
    steps.filter(({ kind }) => kind === "tool"),
  );
  return {
    runs: runs.length,
    failedRuns: runs.filter(({ status }) => status === "error").length,
    firstVisibleTextMs: median(
      runs.flatMap(({ firstVisibleTextMs }) =>
        firstVisibleTextMs === undefined ? [] : [firstVisibleTextMs],
      ),
    ),
    durationMs: median(
      runs.flatMap(({ durationMs }) =>
        durationMs === undefined ? [] : [durationMs],
      ),
    ),
    usage: groupUsage(groups),
    tools: tools.length,
    failedTools: tools.filter(({ status }) => status === "error").length,
  };
}
