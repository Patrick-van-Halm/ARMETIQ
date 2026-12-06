import { invoke } from "@tauri-apps/api/core";
import { record } from "./pi-events";

const kinds = ["run", "model", "tool", "lifecycle", "error"] as const;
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
  startedAt: number;
  status: (typeof statuses)[number];
  durationMs?: number | undefined;
  firstTextMs?: number | undefined;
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

export function identifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w./:@+-]{1,128}$/.test(value)
    ? value
    : undefined;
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

export function meta(value: unknown): TraceMeta | undefined {
  const source = record(value);
  if (!source) return;
  const result: Record<string, string | number | boolean> = {};
  for (const [key, item] of Object.entries(source)) {
    if (!/^\w{1,40}$/.test(key)) continue;
    const safe =
      typeof item === "boolean" ? item : (number(item) ?? identifier(item));
    if (safe !== undefined) result[key] = safe;
  }
  return Object.keys(result).length ? result : undefined;
}

function restoreRow(value: unknown): TraceEvent | undefined {
  const row = record(value);
  if (!row) return;
  const id = identifier(row.id);
  const startedAt = number(row.startedAt);
  const kind = kinds.find((candidate) => candidate === row.kind);
  const status = statuses.find((candidate) => candidate === row.status);
  if (
    !id ||
    startedAt === undefined ||
    !kind ||
    !status ||
    typeof row.name !== "string" ||
    row.name.length > 128
  )
    return;
  return {
    id,
    kind,
    name: row.name,
    startedAt,
    status: status === "running" ? "aborted" : status,
    durationMs: number(row.durationMs),
    firstTextMs: number(row.firstTextMs),
    provider: identifier(row.provider),
    model: identifier(row.model),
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
      const id = identifier(item?.sessionId);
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
