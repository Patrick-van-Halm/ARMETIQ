import {
  type LiveSubagent,
  record,
  type SubagentReport,
  type TimelineItem,
  type ToolActivity,
} from "./pi-events";
import {
  interruptWorkers,
  readSubagentStatus,
  readWorkerRun,
  upsertSubagent,
} from "./subagent-events";

const checkpointType = "armetiq-stack-task";

export const repoLabel = (address: string) => address.replace(/^\d+:/, "");

export function applyStackReport(
  workers: LiveSubagent[],
  report: SubagentReport,
): LiveSubagent[] {
  if (!report.run.repo) return settleFlowReport(workers, report);
  const previous = workers.find(({ id }) => id === report.run.id);
  return upsertSubagent(workers, {
    ...previous,
    ...report.run,
    transcript: report.run.transcript.length
      ? report.run.transcript
      : (previous?.transcript ?? []),
    status: report.status,
    task: previous?.task ?? "",
    startedAt: previous?.startedAt,
    result: report.text,
    reported: true,
  });
}

/** A flow case's final report is authoritative over a live row it settles, e.g. one marked Interrupted. */
function settleFlowReport(
  workers: LiveSubagent[],
  report: SubagentReport,
): LiveSubagent[] {
  const { flow } = report.run;
  const previous = workers.find(({ id }) => id === report.run.id);
  if (!flow || previous?.flow?.runId !== flow.runId) return workers;
  return upsertSubagent(workers, {
    ...previous,
    ...report.run,
    transcript: report.run.transcript.length
      ? report.run.transcript
      : previous.transcript,
    status: report.status,
    result: report.text,
    reported: true,
  });
}

export function applyStackToolResult(
  workers: LiveSubagent[],
  item: ToolActivity,
): LiveSubagent[] {
  if (item.name !== "repo_work" || item.replayedTaskId || !item.subagent)
    return workers;
  if (item.status !== "Finished" && item.status !== "Failed") return workers;
  const { subagent } = item;
  const address = item.args?.repo;
  const previous = workers.find(({ id }) => id === subagent.id);
  const pending = item.delegation === "started" && item.status === "Finished";
  const repo =
    subagent.repo ??
    (typeof address === "string" ? repoLabel(address) : previous?.repo);
  return upsertSubagent(workers, {
    ...previous,
    ...subagent,
    ...(repo && { repo }),
    repoAddress: typeof address === "string" ? address : previous?.repoAddress,
    transcript: subagent.transcript.length
      ? subagent.transcript
      : (previous?.transcript ?? []),
    task:
      typeof item.args?.prompt === "string"
        ? item.args.prompt
        : (previous?.task ?? ""),
    startedAt: previous?.startedAt ?? item.startedAt,
    callId: item.id,
    status:
      pending ||
      previous?.reported ||
      previous?.status === "Stopped" ||
      previous?.status === "Timed out"
        ? (previous?.status ?? "Awaiting report")
        : item.status,
    reported: previous?.reported || !pending,
    result:
      pending || previous?.reported
        ? previous?.result
        : (item.output ?? previous?.result),
  });
}

export function applyStackCheckpoint(
  workers: LiveSubagent[],
  value: unknown,
  replay: boolean,
): LiveSubagent[] {
  const entry = record(value);
  if (entry?.type !== "custom" || entry.customType !== checkpointType)
    return workers;
  const data = record(entry.data);
  const status = readSubagentStatus(data?.status);
  if (
    typeof data?.id !== "string" ||
    !data.id ||
    typeof data.repo !== "string" ||
    !status
  )
    return workers;
  const previous = workers.find(({ id }) => id === data.id);
  // A checkpoint is not a live process: a restart can leave one marked working.
  const incomplete = status === "Running" || status === "Queued";
  const pullRequests: LiveSubagent["pullRequests"] = Array.isArray(
    data.pullRequests,
  )
    ? data.pullRequests.flatMap((item: unknown) => {
        const evidence = record(item);
        const url = typeof item === "string" ? item : evidence?.url;
        if (
          typeof url !== "string" ||
          !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(url)
        )
          return [];
        return [
          {
            url,
            created: typeof item === "string" || evidence?.source === "create",
          },
        ];
      })
    : undefined;
  const saved = readWorkerRun(data.subagent);
  return upsertSubagent(workers, {
    id: data.id,
    model: "",
    transcript: [],
    startedAt: undefined,
    ...previous,
    ...(saved?.id === data.id && {
      ...saved,
      transcript: saved.transcript.length
        ? saved.transcript
        : (previous?.transcript ?? []),
    }),
    // Saved since tasks outlive compaction; older checkpoints have none.
    task: previous?.task || (typeof data.task === "string" ? data.task : ""),
    repo: previous?.repo ?? repoLabel(data.repo),
    repoAddress: data.repo,
    status: incomplete
      ? (previous?.status ?? (replay ? "Interrupted" : status))
      : status,
    result:
      previous?.result ??
      (typeof data.result === "string" ? data.result : undefined),
    reported: previous?.reported || (replay && !incomplete),
    pullRequests,
  });
}

export function restoreStackExecution(
  messages: unknown[],
  items: TimelineItem[],
  live: LiveSubagent[],
): LiveSubagent[] {
  let workers: LiveSubagent[] = [];
  for (const item of items) {
    if (item.kind === "tool") workers = applyStackToolResult(workers, item);
    else if (item.kind === "subagent-report")
      workers = applyStackReport(workers, item);
  }
  for (const message of messages)
    workers = applyStackCheckpoint(workers, message, true);
  const restored = live.reduce((current, worker) => {
    const saved = current.find(({ id }) => id === worker.id);
    return upsertSubagent(current, {
      ...worker,
      transcript: worker.transcript.length
        ? worker.transcript
        : (saved?.transcript ?? []),
      task: worker.task || saved?.task || "",
      ...(saved?.reported && {
        reported: true,
        status: saved.status,
        result: saved.result ?? worker.result,
      }),
      repoAddress: worker.repoAddress ?? saved?.repoAddress,
      pullRequests: worker.pullRequests ?? saved?.pullRequests,
    });
  }, interruptWorkers(workers));
  // Live flow rows are not rebuilt from history, so settle them with any saved report.
  return items.reduce(
    (current, item) =>
      item.kind === "subagent-report" && !item.run.repo
        ? settleFlowReport(current, item)
        : current,
    restored,
  );
}

export function isStackReportPending(worker: LiveSubagent): boolean {
  return (
    Boolean(worker.repo) &&
    (worker.status === "Awaiting report" ||
      (!worker.reported &&
        (worker.status === "Finished" ||
          worker.status === "Failed" ||
          worker.status === "Stopped" ||
          worker.status === "Timed out")))
  );
}
