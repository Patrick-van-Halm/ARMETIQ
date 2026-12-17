import { invoke } from "@tauri-apps/api/core";
import { record } from "./pi-events";

const kinds = ["run", "model", "tool", "worker", "lifecycle", "error"] as const;
const statuses = ["running", "completed", "error", "aborted"] as const;
const usageFields = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "totalTokens",
  "cost",
] as const;
type UsageField = (typeof usageFields)[number];
export type TraceUsage = Readonly<Partial<Record<UsageField, number>>>;
/** Labels and numbers only: never prompt, reply or tool content. */
export type TraceMeta = Readonly<Record<string, string | number | boolean>>;

export type TraceEvent = Readonly<{
  id: string;
  kind: (typeof kinds)[number];
  name: string;
  engineId?: string | undefined;
  previousEngineId?: string | undefined;
  runId?: string | undefined;
  workerId?: string | undefined;
  toolId?: string | undefined;
  startedAt: number;
  status: (typeof statuses)[number];
  durationMs?: number | undefined;
  firstTextMs?: number | undefined;
  firstVisibleTextMs?: number | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  usage?: TraceUsage | undefined;
  meta?: TraceMeta | undefined;
}>;

export type StoredTrace = {
  id: string;
  rows: readonly TraceEvent[];
  updatedAt: number;
};

export function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

export function uuid(value: unknown): string | undefined {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)
    ? value
    : undefined;
}

/** Bound provider/model/tool identifiers; don't accept URLs, paths or key-shaped values. */
export function label(value: unknown, model = false): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > 100 ||
    /(?:^|\/)(?:sk-|gh[pousr]_|github_pat_|AIza|xox[baprs]-|AKIA|ASIA)/u.test(
      value,
    )
  )
    return undefined;
  const pattern = model
    ? /^[\w][\w.+-]*(?:\/[\w][\w.+-]*)?$/
    : /^[\w][\w.+-]*$/;
  return pattern.test(value) ? value : undefined;
}

export function usage(value: unknown): TraceUsage | undefined {
  const source = record(value);
  if (!source) return;
  const counts: Partial<Record<UsageField, number>> = {};
  for (const field of usageFields) {
    const count =
      field === "cost"
        ? number(record(source.cost)?.total ?? source.cost)
        : number(source[field]);
    if (count !== undefined) counts[field] = count;
  }
  return Object.keys(counts).length ? counts : undefined;
}

/**
 * ACP replies carry the agent's per-turn counts in armetiqTurnUsage (null on intermediate replies or
 * when the agent reported none); their top-level counts are context occupancy, so ignore those.
 */
export function modelUsage(value: unknown): TraceUsage | undefined {
  const source = record(value);
  if (!source || !Object.hasOwn(source, "armetiqTurnUsage"))
    return usage(value);
  const turn = record(source.armetiqTurnUsage);
  // Subscription agents report zero cost; keep a real charge if one exists.
  const cost = number(record(source.cost)?.total ?? source.cost) || undefined;
  return usage(
    turn || cost
      ? {
          input: turn?.input,
          output: turn?.output,
          cacheRead: turn?.cacheRead,
          cacheWrite: turn?.cacheWrite,
          cost,
        }
      : undefined,
  );
}

/** Trace meta for an ACP reply: whether it was intermediate and how its session continued. */
export function acpMeta(value: unknown) {
  const source = record(value);
  return {
    intermediate: source?.armetiqIntermediate,
    continuation: source?.armetiqContinuation,
  };
}

const textMeta: Readonly<Record<string, readonly string[]>> = {
  continuation: [
    "initial",
    "continued",
    "session-closed",
    "connection-closed",
    "agent-stale",
    "request-changed",
    "no-new-messages",
    "transcript-changed",
    "incompatible-messages",
    "tool-results-mismatch",
    "turn-in-progress",
    "busy",
    "cache-disabled",
    "continuation-disabled",
    "not-attempted",
  ],
  source: ["draft", "queue", "continue", "loop", "loopCheck", "steer"],
  reason: ["threshold", "overflow"],
  stopReason: ["stop", "length", "toolUse", "error", "aborted"],
  level: ["off", "minimal", "low", "medium", "high", "xhigh"],
  thinkingLevel: ["off", "minimal", "low", "medium", "high", "xhigh"],
  providerThinkingLevel: ["off", "minimal", "low", "medium", "high", "xhigh"],
  workerStatus: [
    "queued",
    "working",
    "waiting",
    "finished",
    "failed",
    "stopped",
    "timed-out",
    "interrupted",
  ],
  command: ["prompt", "steer", "follow_up", "abort", "compact", "clear_queue"],
  errorCategory: [
    "aborted",
    "context_overflow",
    "rate_limit",
    "overloaded",
    "auth",
    "timeout",
    "network",
    "server",
    "invalid_request",
    "other",
  ],
};

const numericMeta = new Set([
  "images",
  "promptChars",
  "queuedMs",
  "clientQueueMs",
  "firstTokenMs",
  "firstStreamUpdateMs",
  "thinkingMs",
  "thinkingBlocks",
  "toolCalls",
  "toolCallWritingMs",
  "stopMs",
  "turns",
  "updates",
  "tokensBefore",
  "tokensAfter",
  "sessionTokens",
  "contextTokens",
  "attempt",
  "maxAttempts",
  "delayMs",
  "steering",
  "followUp",
  "workerQueueMs",
  "workerLastProgressMs",
]);
const booleanMeta = new Set([
  "stoppedByUser",
  "durationMeasured",
  "willRetry",
  "intermediate",
]);

export function meta(value: unknown): TraceMeta | undefined {
  const source = record(value);
  if (!source) return;
  const result: Record<string, string | number | boolean> = {};
  for (const [key, item] of Object.entries(source)) {
    const safe =
      typeof item === "boolean" && booleanMeta.has(key)
        ? item
        : numericMeta.has(key)
          ? number(item)
          : key === "responseModel"
            ? label(item, true)
            : typeof item === "string" &&
                Object.hasOwn(textMeta, key) &&
                textMeta[key]?.includes(item)
              ? item
              : undefined;
    if (safe !== undefined) result[key] = safe;
  }
  return Object.keys(result).length ? result : undefined;
}

const fixedNames = new Set([
  "Run",
  "Model",
  "Model response failed",
  "Tool",
  "Repository worker",
  "Subagent",
  "Compaction",
  "Compaction failed",
  "Engine ready",
  "Engine restarted",
  "Engine error",
  "Engine disconnected",
  "Retry scheduled",
  "Retry finished",
  "Summary retry scheduled",
  "Summary retry started",
  "Summary retry finished",
  "Retry failed",
  "Prompt rejected",
  "Command failed",
  "Agent started",
  "Agent ended; retry pending",
  "Agent ended",
  "Queue changed",
  "Thinking level changed",
  "Session renamed",
  "Extension entry added",
  "Extension error",
  "Steering message sent",
  "Steering dispatch requested",
  "Stop requested",
]);

function restoreRow(value: unknown): TraceEvent | undefined {
  const row = record(value);
  if (!row) return;
  const id = uuid(row.id);
  const startedAt = number(row.startedAt);
  const kind = kinds.find((candidate) => candidate === row.kind);
  const status = statuses.find((candidate) => candidate === row.status);
  if (
    !id ||
    startedAt === undefined ||
    startedAt > 8.64e15 ||
    !kind ||
    !status ||
    typeof row.name !== "string" ||
    row.name.length > 128
  )
    return;
  return {
    id,
    kind,
    name: fixedNames.has(row.name)
      ? row.name
      : kind === "model"
        ? (label(row.model, true) ?? "Model")
        : kind === "tool"
          ? (label(row.name) ?? "Tool")
          : "Session event",
    engineId: uuid(row.engineId),
    previousEngineId: uuid(row.previousEngineId),
    runId: uuid(row.runId),
    workerId: uuid(row.workerId),
    toolId: uuid(row.toolId),
    startedAt,
    status: status === "running" ? "aborted" : status,
    durationMs: number(row.durationMs),
    firstTextMs: number(row.firstTextMs),
    firstVisibleTextMs: number(row.firstVisibleTextMs),
    provider: label(row.provider),
    model: label(row.model, true),
    usage: usage(row.usage),
    meta: meta(row.meta),
  };
}

/** Rows are appended as snapshots; the last line for an ID is its current state. */
function restoreRows(rows: unknown): TraceEvent[] {
  if (!Array.isArray(rows)) return [];
  const saved: unknown[] = rows;
  const latest = new Map<string, TraceEvent>();
  for (const value of saved) {
    const row = restoreRow(value);
    if (row) latest.set(row.id, row);
  }
  return [...latest.values()];
}

export async function loadTraces(): Promise<StoredTrace[]> {
  const saved = await invoke<unknown>("load_session_telemetry");
  if (!Array.isArray(saved)) return [];
  const entries: unknown[] = saved;
  return entries
    .flatMap((entry) => {
      const item = record(entry);
      const id = uuid(item?.sessionId);
      const rows = restoreRows(item?.rows);
      return id && rows.length
        ? [{ id, rows, updatedAt: number(item?.updatedAt) ?? 0 }]
        : [];
    })
    .sort((a, b) => a.updatedAt - b.updatedAt);
}

/** Appends rows beside the session's log; false until Pi has written that log. */
export function appendTrace(
  sessionId: string,
  rows: readonly TraceEvent[],
): Promise<boolean> {
  return invoke<boolean>("append_session_telemetry", { sessionId, rows });
}

export function clearTraces(): Promise<void> {
  return invoke("clear_session_telemetry");
}
