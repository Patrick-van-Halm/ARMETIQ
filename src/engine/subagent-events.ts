import { splitSuggestions } from "./follow-up-suggestions";
import {
  type FlowStage,
  type LiveSubagent,
  readDuration,
  readTimestamp,
  record,
  type SubagentEntry,
  type SubagentReport,
  type SubagentRun,
  type SubagentStatus,
  type ToolActivity,
} from "./pi-events";

/** Live worker snapshots arrive as notices with this prefix. */
export const subagentNotice = "armetiq-subagent:";
const reportType = "armetiq-subagent";

export function readSubagentStatus(
  value: unknown,
): Exclude<SubagentStatus, "Awaiting report" | "Interrupted"> | undefined {
  switch (value) {
    case "queued":
      return "Queued";
    case "timed-out":
      return "Timed out";
    case "working":
      return "Running";
    case "waiting":
      return "Waiting";
    case "finished":
      return "Finished";
    case "failed":
      return "Failed";
    case "stopped":
      return "Stopped";
    default:
      return undefined;
  }
}

function readNestedSubagentCall(value: unknown): SubagentEntry["nested"] {
  const call = record(value);
  const status = call?.status;
  if (
    typeof call?.parentId !== "string" ||
    !call.parentId ||
    (status !== "Running" && status !== "Finished" && status !== "Failed")
  )
    return undefined;
  return {
    parentId: call.parentId,
    status,
    startedAt: readDuration(call.startedAt),
    output: typeof call.output === "string" ? call.output : undefined,
    durationMs: readDuration(call.durationMs),
  };
}

const stageNumber = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;

function readFlowStage(value: unknown): FlowStage | undefined {
  const flow = record(value);
  const stage = stageNumber(flow?.stage);
  const stages = stageNumber(flow?.stages);
  const name = typeof flow?.name === "string" ? flow.name.trim() : "";
  if (
    typeof flow?.runId !== "string" ||
    !flow.runId ||
    !stage ||
    !stages ||
    stage > stages ||
    !name
  )
    return undefined;
  const { agent, handoff, provider, fallbackFrom } = flow;
  const waitUntil = stageNumber(flow.waitUntil);
  const validates = Array.isArray(flow.validates)
    ? flow.validates.flatMap((target: unknown) =>
        typeof target === "string" && target.trim() ? [target.trim()] : [],
      )
    : [];
  return {
    runId: flow.runId,
    ...(typeof agent === "string" && agent.trim() && { agent: agent.trim() }),
    stage,
    stages,
    name,
    ...(typeof provider === "string" &&
      provider.trim() && { provider: provider.trim() }),
    ...(validates.length > 0 && { validates }),
    ...(waitUntil && { waitUntil }),
    ...(typeof fallbackFrom === "string" &&
      fallbackFrom.trim() && { fallbackFrom: fallbackFrom.trim() }),
    ...((handoff === "finished" || handoff === "interrupted") && { handoff }),
  };
}

export function readWorkerRun(value: unknown): SubagentRun | undefined {
  const run = record(value);
  if (
    typeof run?.id !== "string" ||
    typeof run.model !== "string" ||
    !Array.isArray(run.transcript)
  )
    return undefined;
  const suggestions = new Set<string>();
  const transcript = run.transcript.flatMap<SubagentEntry>((value: unknown) => {
    const entry = record(value);
    if (typeof entry?.role !== "string" || typeof entry.text !== "string")
      return [];
    const { id } = entry;
    const nested = readNestedSubagentCall(entry.nested);
    const subagent =
      entry.role === "tool" && entry.subagent !== undefined
        ? readWorkerRun(entry.subagent)
        : undefined;
    if (
      entry.nested !== undefined &&
      (entry.role !== "tool" || !nested || typeof id !== "string" || !id)
    )
      return [];
    // A reused worker retains its earlier assignments in the same transcript.
    if (entry.role === "orchestrator") suggestions.clear();
    const reply =
      entry.role === "assistant" ? splitSuggestions(entry.text) : null;
    for (const action of reply?.suggestions ?? subagent?.suggestions ?? [])
      suggestions.add(action);
    return [
      {
        role: entry.role,
        text: reply?.text ?? entry.text,
        ...(typeof id === "string" && id && { id }),
        ...(nested && { nested }),
        ...(subagent && { subagent }),
      },
    ];
  });
  const { caseName, effort, name, repo, speed, tokens } = run;
  const flow = readFlowStage(run.flow);
  return {
    id: run.id,
    ...(typeof name === "string" && name.trim() && { name: name.trim() }),
    model: run.model,
    ...(typeof effort === "string" && effort.trim() && { effort }),
    ...((speed === "default" || speed === "fast" || speed === "ultrafast") && {
      speed,
    }),
    ...(typeof tokens === "number" &&
      Number.isSafeInteger(tokens) &&
      tokens >= 0 && { tokens }),
    ...(typeof repo === "string" && repo && { repo }),
    ...(typeof caseName === "string" &&
      caseName.trim() && { caseName: caseName.trim() }),
    ...(flow && { flow }),
    transcript,
    ...(suggestions.size && { suggestions: [...suggestions] }),
  };
}

/** The worker a `subagent` tool result names, and whether the call started, answered or followed up with it. */
export function readSubagent(
  result: unknown,
): Pick<
  ToolActivity,
  "subagent" | "delegation" | "stackRepo" | "replayedTaskId"
> {
  const details = record(record(result)?.details);
  const subagent = readWorkerRun(details?.subagent);
  const action = details?.action;
  const { stackRepo, taskId } = details ?? {};
  return {
    ...(subagent && { subagent }),
    ...(typeof stackRepo === "string" && stackRepo && { stackRepo }),
    ...(action === "replayed" &&
      typeof taskId === "string" &&
      taskId && {
        replayedTaskId: taskId,
      }),
    ...((action === "started" ||
      action === "answered" ||
      action === "followed-up") && { delegation: action }),
  };
}

/** A worker's finish, question or stop, from a saved or streamed custom message. */
export function readSubagentReport(value: unknown): SubagentReport | undefined {
  const message = record(value);
  if (message?.customType !== reportType) return undefined;
  const details = record(message.details);
  const run = readWorkerRun(details?.subagent);
  const report = record(details?.report);
  const status = readSubagentStatus(report?.status);
  if (
    !run ||
    !status ||
    status === "Running" ||
    status === "Queued" ||
    typeof report?.text !== "string"
  )
    return undefined;
  // A long worker transcript may have been clipped before the final choices.
  const reply = splitSuggestions(report.text);
  if (reply.suggestions.length)
    run.suggestions = [
      ...new Set([...reply.suggestions, ...(run.suggestions ?? [])]),
    ];
  // Session entries carry ISO timestamps; messages carry milliseconds.
  const { timestamp } = message;
  return {
    kind: "subagent-report",
    id:
      run.repo && status !== "Waiting"
        ? `stack-report:${run.id}`
        : typeof details?.attemptId === "string" && details.attemptId
          ? `worker-report:${details.attemptId}:${status}`
          : typeof message.id === "string" && message.id
            ? message.id
            : crypto.randomUUID(),
    status,
    text: reply.text,
    durationMs: readDuration(report.durationMs),
    run,
    sentAt: readTimestamp(
      typeof timestamp === "string" ? Date.parse(timestamp) : timestamp,
    ),
  };
}

export function interruptWorkers(workers: LiveSubagent[]): LiveSubagent[] {
  return workers.map((worker) =>
    worker.status === "Running" ||
    worker.status === "Queued" ||
    worker.status === "Waiting" ||
    worker.status === "Awaiting report" ||
    (worker.repo && !worker.reported && worker.status !== "Interrupted")
      ? { ...worker, status: "Interrupted" }
      : worker,
  );
}

export function upsertSubagent(
  subagents: LiveSubagent[],
  next: LiveSubagent,
): LiveSubagent[] {
  const index = subagents.findIndex(({ id }) => id === next.id);
  return index < 0
    ? [...subagents, next]
    : subagents.map((item, i) => (i === index ? next : item));
}

/** Merges a live worker snapshot from a notice into the status list. */
export function applySubagentNotice(
  subagents: LiveSubagent[],
  message: string,
): LiveSubagent[] {
  let value: unknown;
  try {
    value = JSON.parse(message.slice(subagentNotice.length));
  } catch {
    return subagents;
  }
  const run = readWorkerRun(value);
  const data = record(value);
  const status = readSubagentStatus(data?.status);
  if (!run || !status) return subagents;
  const previous =
    run.repo || run.flow
      ? subagents.find(
          ({ id, flow }) => id === run.id && flow?.runId === run.flow?.runId,
        )
      : undefined;
  if (
    previous &&
    (previous.status === "Finished" ||
      previous.status === "Failed" ||
      previous.status === "Stopped" ||
      previous.status === "Timed out") &&
    (status === "Queued" || status === "Running")
  )
    return subagents;
  const updatedAt = readTimestamp(data?.updatedAt);
  const offset = updatedAt === undefined ? 0 : Date.now() - updatedAt;
  const localTime = (value: unknown) => {
    const time = readTimestamp(value);
    return time === undefined ? undefined : time + offset;
  };
  return upsertSubagent(subagents, {
    ...previous,
    ...run,
    transcript: run.transcript.length
      ? run.transcript
      : (previous?.transcript ?? []),
    status: previous?.reported ? previous.status : status,
    task: typeof data?.task === "string" ? data.task : (previous?.task ?? ""),
    startedAt: localTime(data?.startedAt) ?? previous?.startedAt,
    lastProgressAt: localTime(data?.lastProgressAt) ?? previous?.lastProgressAt,
    result:
      previous?.result ??
      (typeof data?.result === "string"
        ? splitSuggestions(data.result).text
        : undefined),
    callId: typeof data?.callId === "string" ? data.callId : previous?.callId,
  });
}
