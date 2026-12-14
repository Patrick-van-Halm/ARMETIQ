import type {
  SubagentReport,
  TimelineItem,
  ToolActivity,
} from "../engine/pi-events";

export type SubagentItem = ToolActivity | SubagentReport;
export type WorkerState = "running" | "failed" | "stopped" | "done";
/** Each worker's latest state across the whole session, keyed like `WorkerEntry.key`. */
export type WorkerStates = ReadonlyMap<string, WorkerState>;

/** One worker with every event it had in the group, latest last. */
export type WorkerEntry = {
  key: string;
  latest: SubagentItem;
  events: number;
  state: WorkerState;
};

function workerKey(item: SubagentItem): string {
  if (item.kind === "subagent-report") return `worker:${item.run.id}`;
  const id =
    item.subagent?.id ??
    (typeof item.args?.id === "string" ? item.args.id : "");
  if (id) return `worker:${id}`;
  return item.id;
}

function workerState(item: SubagentItem): WorkerState {
  if (item.kind === "subagent-report") {
    if (item.status === "Finished") return "done";
    if (item.status === "Stopped") return "stopped";
    return item.status === "Waiting" ? "running" : "failed";
  }
  if (item.status === "Failed") return "failed";
  if (item.status === "Running") return "running";
  // A start or follow-up returns at once; the worker is still going until its report.
  return item.delegation && item.name !== "repo_work" ? "running" : "done";
}

/** Merges events for the same worker into one entry at its first position, showing its latest event. */
export function groupWorkers(
  items: SubagentItem[],
  session?: WorkerStates,
): WorkerEntry[] {
  const entries = new Map<string, WorkerEntry>();
  for (const item of items) {
    const key = workerKey(item);
    const previous = entries.get(key);
    entries.set(key, {
      key,
      latest: item,
      events: (previous?.events ?? 0) + 1,
      state: workerState(item),
    });
  }
  // A report or stop in a later reply settles a worker this group only saw start.
  return [...entries.values()].map((entry) => {
    const state = session?.get(entry.key);
    return state ? { ...entry, state } : entry;
  });
}

const isSubagentItem = (item: TimelineItem): item is SubagentItem =>
  item.kind === "subagent-report" ||
  (item.kind === "tool" &&
    (item.name === "subagent" ||
      item.name === "repo_work" ||
      Boolean(item.subagent)));

export function sessionWorkerStates(items: readonly TimelineItem[]) {
  const states = new Map<string, WorkerState>();
  for (const item of items)
    if (isSubagentItem(item)) states.set(workerKey(item), workerState(item));
  return states;
}

function countStates(entries: WorkerEntry[]) {
  const counts = { running: 0, failed: 0, stopped: 0, done: 0 };
  for (const entry of entries) counts[entry.state] += 1;
  return counts;
}

/** The compact line's text, e.g. "9 workers · 6 done, 3 running". */
export function summarizeWorkers(entries: WorkerEntry[], repos: boolean) {
  const { running, failed, stopped, done } = countStates(entries);
  const noun = repos ? "repo worker" : "worker";
  const parts = [
    done && `${done} done`,
    running && `${running} running`,
    failed && `${failed} failed`,
    stopped && `${stopped} stopped`,
  ].filter(Boolean);
  return `${entries.length} ${noun}${entries.length === 1 ? "" : "s"} · ${parts.join(", ")}`;
}
