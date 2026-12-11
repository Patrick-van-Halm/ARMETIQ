import {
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

function readStatus(value: unknown): SubagentStatus | undefined {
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

function readRun(value: unknown): SubagentRun | undefined {
  const run = record(value);
  if (
    typeof run?.id !== "string" ||
    typeof run.model !== "string" ||
    !Array.isArray(run.transcript)
  )
    return undefined;
  const transcript = run.transcript.flatMap<SubagentEntry>((value: unknown) => {
    const entry = record(value);
    if (typeof entry?.role !== "string" || typeof entry.text !== "string")
      return [];
    const { id } = entry;
    const nested = readNestedSubagentCall(entry.nested);
    const subagent =
      entry.role === "tool" && entry.subagent !== undefined
        ? readRun(entry.subagent)
        : undefined;
    if (
      entry.nested !== undefined &&
      (entry.role !== "tool" || !nested || typeof id !== "string" || !id)
    )
      return [];
    return [
      {
        role: entry.role,
        text: entry.text,
        ...(typeof id === "string" && id && { id }),
        ...(nested && { nested }),
        ...(subagent && { subagent }),
      },
    ];
  });
  const { effort, name, repo, speed, tokens } = run;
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
    transcript,
  };
}

/** The worker a `subagent` tool result names, and whether the call started, answered or followed up with it. */
export function readSubagent(
  result: unknown,
): Pick<ToolActivity, "subagent" | "delegation"> {
  const details = record(record(result)?.details);
  const subagent = readRun(details?.subagent);
  const action = details?.action;
  return {
    ...(subagent && { subagent }),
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
  const run = readRun(details?.subagent);
  const report = record(details?.report);
  const status = readStatus(report?.status);
  if (
    !run ||
    !status ||
    status === "Running" ||
    status === "Queued" ||
    typeof report?.text !== "string"
  )
    return undefined;
  // Session entries carry ISO timestamps; messages carry milliseconds.
  const { timestamp } = message;
  return {
    kind: "subagent-report",
    id:
      typeof message.id === "string" && message.id
        ? message.id
        : crypto.randomUUID(),
    status,
    text: report.text,
    durationMs: readDuration(report.durationMs),
    run,
    sentAt: readTimestamp(
      typeof timestamp === "string" ? Date.parse(timestamp) : timestamp,
    ),
  };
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
  const run = readRun(value);
  const data = record(value);
  const status = readStatus(data?.status);
  if (!run || !status) return subagents;
  const next: LiveSubagent = {
    ...run,
    status,
    task: typeof data?.task === "string" ? data.task : "",
    startedAt: readTimestamp(data?.startedAt),
    lastProgressAt: readTimestamp(data?.lastProgressAt),
    result: typeof data?.result === "string" ? data.result : undefined,
  };
  return subagents.some(({ id }) => id === next.id)
    ? subagents.map((item) => (item.id === next.id ? next : item))
    : [...subagents, next];
}
