import type {
  LiveSubagent,
  TimelineItem,
  ToolActivity,
} from "../engine/pi-events";
import { repoLabel } from "../engine/stack-execution";

function explicitRepo(item: ToolActivity): string | undefined {
  const { repo, path } = item.args ?? {};
  if (typeof repo === "string" && repo.trim()) return repo;
  if (typeof path === "string")
    return /^((?:\d+:)[^/\\]+)[/\\]/.exec(path)?.[1];
  return undefined;
}

export type ExecutionRow = LiveSubagent & { direct?: true };

function lastPrompt(items: TimelineItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item?.kind === "message" && item.role === "user" && !item.steered)
      return i;
  }
  return 0;
}

/** The latest direct operation per member, plus any earlier calls still running. */
export function stackToolExecution(
  items: TimelineItem[],
  first: number | undefined,
  workers: LiveSubagent[],
): ExecutionRow[] {
  const start = first ?? lastPrompt(items);
  const assigned = new Set(workers.map(({ callId }) => callId));
  const recent = new Map<string, ExecutionRow>();
  const running: ExecutionRow[] = [];
  function read(item: ToolActivity) {
    item.children?.forEach(read);
    if (
      item.replayedTaskId ||
      assigned.has(item.id) ||
      item.name === "repo_steer"
    )
      return;
    if (
      item.name === "repo_work" &&
      (item.subagent || item.status === "Finished")
    )
      return;
    const repoAddress = item.stackRepo ?? explicitRepo(item);
    if (!repoAddress) return;
    const execution: ExecutionRow = {
      id: item.id,
      direct: true,
      repo: repoLabel(repoAddress),
      repoAddress,
      model: item.name,
      task: "",
      transcript: [],
      startedAt: item.startedAt,
      status: item.status,
      // Direct calls finish inside the coordinator; there is no separate report.
      reported: true,
      result:
        item.status === "Failed" || item.status === "Interrupted"
          ? item.output
          : undefined,
    };
    if (item.status === "Running") running.push(execution);
    else recent.set(repoAddress, execution);
  }
  for (let i = start; i < items.length; i++) {
    const item = items[i];
    if (item?.kind === "tool") read(item);
  }
  const busy = new Set(running.map(({ repoAddress }) => repoAddress));
  return [
    ...running,
    ...[...recent.values()].filter(({ repoAddress }) => !busy.has(repoAddress)),
  ];
}
