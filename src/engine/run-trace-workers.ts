import { record } from "./pi-events";
import { add, finish, replace, type Trace } from "./run-trace-rows";
import { meta, number, usage, uuid } from "./run-trace-store";
import { subagentNotice } from "./subagent-events";

/** Correlate each assignment with its tool without storing raw tool IDs or worker content. */
export function recordWorker(
  trace: Trace,
  event: Record<string, unknown>,
  now: number,
) {
  const message = event.message;
  if (
    event.method !== "notify" ||
    typeof message !== "string" ||
    !message.startsWith(subagentNotice)
  )
    return;
  let value: unknown;
  try {
    value = JSON.parse(message.slice(subagentNotice.length));
  } catch {
    return;
  }
  const worker = record(value);
  const repository = typeof worker?.repo === "string";
  const workerId = uuid(repository ? worker?.id : worker?.attemptId);
  const callId = worker?.callId;
  const queuedAt = number(worker?.queuedAt);
  const updatedAt = number(worker?.updatedAt) ?? now;
  if (
    !workerId ||
    typeof callId !== "string" ||
    queuedAt === undefined ||
    queuedAt > updatedAt
  )
    return;
  const status = worker?.status;
  if (
    status !== "queued" &&
    status !== "working" &&
    status !== "waiting" &&
    status !== "finished" &&
    status !== "failed" &&
    status !== "stopped" &&
    status !== "timed-out"
  )
    return;
  const previous = trace.workers.get(workerId);
  const tool = trace.tools.get(callId) ?? trace.workerTools.get(callId);
  if (!previous && tool?.name !== (repository ? "repo_work" : "subagent"))
    return;
  const startedAt = number(worker?.startedAt);
  const workerQueueMs =
    startedAt !== undefined && startedAt >= queuedAt
      ? startedAt - queuedAt
      : undefined;
  const lastProgressAt = number(worker?.lastProgressAt);
  const running = status === "queued" || status === "working";
  if (!running && !previous) return;
  const counts = record(worker?.usage);
  const observed = counts && usage({ ...counts, cost: counts.costUsd });
  if (running && previous?.meta?.workerStatus === status && !observed) return;
  const details = meta({
    workerStatus: status,
    workerQueueMs,
    workerLastProgressMs:
      !running &&
      startedAt !== undefined &&
      lastProgressAt !== undefined &&
      lastProgressAt >= startedAt
        ? lastProgressAt - startedAt
        : undefined,
  });
  const row =
    previous ??
    add(trace, {
      kind: "worker",
      name: repository ? "Repository worker" : "Subagent",
      workerId,
      toolId: tool?.id,
      runId: tool?.runId,
      // The worker may run on a host with a different wall clock.
      startedAt: Math.max(0, now - (updatedAt - queuedAt)),
      status: "running",
      usage: observed,
      meta: details,
    });
  if (running) {
    trace.workers.set(
      workerId,
      previous ? replace(trace, row, { meta: details, usage: observed }) : row,
    );
    return;
  }
  const finishedAt = number(worker?.finishedAt);
  replace(trace, row, {
    status:
      status === "finished" || status === "waiting"
        ? "completed"
        : status === "stopped"
          ? "aborted"
          : "error",
    durationMs:
      finishedAt !== undefined && finishedAt >= queuedAt
        ? finishedAt - queuedAt
        : undefined,
    meta: details,
    usage: observed ?? row.usage,
  });
  trace.workers.delete(workerId);
  trace.workerTools.delete(callId);
}

export function interruptWorkers(trace: Trace, now: number) {
  for (const row of trace.workers.values())
    finish(trace, row, "aborted", now, {
      meta: { ...row.meta, workerStatus: "interrupted" },
    });
  trace.workers.clear();
}
