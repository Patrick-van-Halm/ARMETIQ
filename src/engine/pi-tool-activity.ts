import {
  checkOutcome,
  errorText,
  readAskAnswers,
  readDuration,
  readToolOutput,
  record,
  type TimelineItem,
  type ToolActivity,
} from "./pi-events";
import { readSubagent } from "./subagent-events";

function readActivity(
  event: Record<string, unknown>,
  id: string,
  now: number,
  previous?: ToolActivity,
): ToolActivity {
  const ended = event.type === "tool_execution_end";
  const result = ended ? event.result : event.partialResult;
  return {
    ...previous,
    kind: "tool",
    id,
    name: errorText(event.toolName, previous?.name ?? "Tool"),
    status: ended
      ? event.isError === true
        ? "Failed"
        : "Finished"
      : "Running",
    args: record(event.args) ?? previous?.args,
    output: readToolOutput(result) ?? previous?.output,
    startedAt: previous?.startedAt ?? (ended ? undefined : now),
    endedAt: ended ? now : undefined,
    durationMs: readDuration(event.durationMs),
    ...checkOutcome(result),
    ...readAskAnswers(result),
    ...readSubagent(result),
  };
}

function updateNested(
  item: ToolActivity,
  parentId: string,
  id: string,
  read: (previous?: ToolActivity) => ToolActivity,
): ToolActivity {
  if (item.id === parentId) {
    const children = item.children ?? [];
    return {
      ...item,
      children: children.some((child) => child.id === id)
        ? children.map((child) => (child.id === id ? read(child) : child))
        : [...children, read()],
    };
  }
  if (!item.children || !parentId.startsWith(`${item.id}/`)) return item;
  return {
    ...item,
    children: item.children.map((child) =>
      updateNested(child, parentId, id, read),
    ),
  };
}

export function updateToolActivity(
  items: TimelineItem[],
  event: Record<string, unknown>,
  now: number,
): TimelineItem[] {
  const id = event.toolCallId;
  if (typeof id !== "string" || !id) return items;
  const read = (previous?: ToolActivity) =>
    readActivity(event, id, now, previous);
  const parentId = event.parentToolCallId;
  if (typeof parentId === "string" && parentId) {
    return items.map((item) =>
      item.kind === "tool" ? updateNested(item, parentId, id, read) : item,
    );
  }
  const index = items.findIndex(
    (item) => item.kind === "tool" && item.id === id,
  );
  return index === -1
    ? [...items, read()]
    : items.map((item, i) =>
        i === index && item.kind === "tool" ? read(item) : item,
      );
}

export function findToolActivity(
  items: TimelineItem[],
  id: string,
): ToolActivity | undefined {
  for (const item of items) {
    if (item.kind !== "tool") continue;
    if (item.id === id) return item;
    if (item.children && id.startsWith(`${item.id}/`))
      return findToolActivity(item.children, id);
  }
  return undefined;
}

export function interruptTool(item: ToolActivity, now: number): ToolActivity {
  const children = item.children?.map((child) => interruptTool(child, now));
  if (item.status !== "Running") return children ? { ...item, children } : item;
  return {
    ...item,
    children,
    status: "Interrupted",
    endedAt: now,
    durationMs:
      item.startedAt === undefined
        ? undefined
        : Math.max(0, now - item.startedAt),
  };
}
