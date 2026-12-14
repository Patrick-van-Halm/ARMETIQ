import {
  checkOutcome,
  compactionMarker,
  errorText,
  readAskAnswers,
  readDuration,
  readMessage,
  readTimestamp,
  readToolOutput,
  record,
  type TimelineItem,
  type ToolActivity,
} from "./pi-events";
import { readSubagent, readSubagentReport } from "./subagent-events";

function readNestedCalls(message: Record<string, unknown>, rootId: string) {
  const calls = record(message.nestedCalls)?.calls;
  if (!Array.isArray(calls)) return undefined;
  const items = new Map<string, ToolActivity>();
  for (const value of calls) {
    const call = record(value);
    if (
      typeof call?.id !== "string" ||
      !call.id.startsWith(`${rootId}/`) ||
      typeof call.name !== "string" ||
      (call.status !== "ok" &&
        call.status !== "error" &&
        call.status !== "unfinished")
    )
      continue;
    items.set(call.id, {
      kind: "tool",
      id: call.id,
      name: call.name,
      status:
        call.status === "ok"
          ? "Finished"
          : call.status === "error"
            ? "Failed"
            : "Interrupted",
      args: record(call.arguments),
      output: typeof call.error === "string" ? call.error : undefined,
      durationMs: readDuration(call.durationMs),
    });
  }
  const children: ToolActivity[] = [];
  for (const item of items.values()) {
    // Pi stores the calls in a flat list; each ID extends its parent’s ID.
    const parent = items.get(item.id.slice(0, item.id.lastIndexOf("/")));
    if (parent) {
      parent.children ??= [];
      parent.children.push(item);
    } else children.push(item);
  }
  return children.length ? children : undefined;
}

export function readHistory(messages: unknown[]): TimelineItem[] {
  const inputs = new Map<string, Record<string, unknown>>();
  const workerReports = new Set<string>();
  return messages.flatMap((value): TimelineItem[] => {
    const message = record(value);
    if (message?.role === "compactionSummary")
      return [compactionMarker(message.tokensBefore)];
    if (message?.role === "assistant" && Array.isArray(message.content)) {
      for (const value of message.content) {
        const block = record(value);
        const args = record(block?.arguments);
        if (block?.type === "toolCall" && typeof block.id === "string" && args)
          inputs.set(block.id, args);
      }
    }
    if (
      message?.role === "toolResult" &&
      typeof message.toolCallId === "string" &&
      message.toolCallId
    ) {
      return [
        {
          kind: "tool",
          id: message.toolCallId,
          name: errorText(message.toolName, "Tool"),
          status: message.isError === true ? "Failed" : "Finished",
          args: inputs.get(message.toolCallId),
          output: readToolOutput(message),
          durationMs: readDuration(message.durationMs),
          endedAt: readTimestamp(message.timestamp),
          children: readNestedCalls(message, message.toolCallId),
          ...checkOutcome(message),
          ...readAskAnswers(message),
          ...readSubagent(message),
        },
      ];
    }
    const report = readSubagentReport(value);
    if (report) {
      if (workerReports.has(report.id)) return [];
      workerReports.add(report.id);
      return [report];
    }
    const entry = readMessage(value);
    return entry ? [entry] : [];
  });
}
