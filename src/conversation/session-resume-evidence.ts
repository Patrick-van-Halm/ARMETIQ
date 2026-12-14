import type {
  LiveSubagent,
  SubagentReport,
  TimelineItem,
  ToolActivity,
} from "../engine/pi-events";

function workerId(item: ToolActivity) {
  return (
    item.subagent?.id ??
    (typeof item.args?.id === "string" ? item.args.id : undefined)
  );
}

export function resumeEvidence(
  items: readonly TimelineItem[],
  workers: readonly LiveSubagent[],
) {
  const tasks = new Map<string, string>();
  const reports = new Map<string, SubagentReport>();
  const outstanding = new Map<
    string,
    {
      label: string;
      itemId: string;
      question?: string;
      task?: string | undefined;
    }
  >();
  let result: { id: string; label: string; text: string } | undefined;
  for (const item of items) {
    if (
      item.kind === "message" &&
      item.role === "assistant" &&
      item.text.trim()
    ) {
      result = { id: item.id, label: "Latest reply", text: item.text };
    } else if (item.kind === "subagent-report") {
      const { run } = item;
      reports.set(run.id, item);
      const label = run.repo ?? run.name ?? `Worker ${run.id}`;
      outstanding.delete(run.id);
      if (item.status === "Waiting") {
        if (!run.repo)
          outstanding.set(run.id, {
            label,
            itemId: item.id,
            question: item.text,
            task: tasks.get(run.id),
          });
      } else {
        result = {
          id: item.id,
          label: `Saved report · ${label}`,
          text: item.text,
        };
      }
    } else if (item.kind === "tool" && item.name === "subagent") {
      const id = workerId(item);
      if (!id) continue;
      const task = item.args?.task;
      if (item.delegation === "started" && typeof task === "string")
        tasks.set(id, task);
      if (
        (item.status === "Finished" && item.delegation) ||
        item.status === "Interrupted"
      ) {
        outstanding.delete(id);
        outstanding.set(id, {
          label: item.subagent?.name ?? `Worker ${id}`,
          itemId: item.id,
          task: tasks.get(id),
        });
      }
    }
  }
  const active = new Set(
    workers
      .filter((worker) => worker.status !== "Interrupted")
      .map(({ id }) => id),
  );
  const unresolved = [...outstanding]
    .filter(([id]) => !active.has(id))
    .at(-1)?.[1];
  const repos = new Map<string, LiveSubagent>();
  for (const worker of workers) {
    const repo = worker.repoAddress ?? worker.repo;
    if (repo) repos.set(repo, worker);
  }
  const interrupted = [...repos.values()].filter(
    (worker) => worker.status === "Interrupted",
  );
  const waiting = [...repos.values()].filter(
    (worker) =>
      worker.status === "Waiting" ||
      (worker.status === "Interrupted" &&
        reports.get(worker.id)?.status === "Waiting"),
  );
  const stackIssue = interrupted[0] ?? waiting[0];
  const report = stackIssue && reports.get(stackIssue.id);
  return {
    result,
    unresolved,
    interrupted,
    waiting,
    stackItemId: report?.id ?? stackIssue?.callId,
  };
}

type RepoEvidence = {
  latest?: LiveSubagent | undefined;
  report?: SubagentReport | undefined;
};

/** File-view member names are unique; worker names need their canonical index. */
export function stackResumeEvidence(
  labels: readonly string[],
  items: readonly TimelineItem[],
  workers: readonly LiveSubagent[],
) {
  const evidence = new Map<string, RepoEvidence>();
  const memberByWorker = new Map<string, string>();
  for (const worker of workers) {
    const address = worker.repoAddress;
    const match = /^(\d+):(.+)$/.exec(address ?? "");
    const display = (match?.[2] ?? worker.repo)?.replace(/[\\/]/g, "-");
    if (!display) continue;
    const index = Number(match?.[1]) - 1;
    const label = match ? labels[index] : display;
    if (!label || !labels.includes(label)) continue;
    if (label !== display && !label.startsWith(`${display} (`)) continue;
    if (!match && labels.some((name) => name.startsWith(`${display} (`)))
      continue;
    memberByWorker.set(worker.id, label);
    evidence.set(label, { latest: worker });
  }
  for (const item of items) {
    if (item.kind !== "subagent-report" || !item.run.repo) continue;
    const label = memberByWorker.get(item.run.id);
    if (label) evidence.set(label, { ...evidence.get(label), report: item });
  }
  return evidence;
}
