import type {
  AssistantAuthor,
  ChatMessage,
  CompactionMarker,
  TimelineItem,
  ToolActivity,
} from "../engine/pi-events";
import {
  activityEnd,
  idleAfter,
  THOUGHT_GRACE_MS,
  toolStart,
} from "./reply-stats";
import type { SubagentItem } from "./subagent-group";

export type Segment =
  | { kind: "text"; id: string; text: string }
  | { kind: "progress"; id: string; text: string }
  | { kind: "tools"; id: string; items: ToolActivity[] }
  | { kind: "subagents"; id: string; items: SubagentItem[] }
  | { kind: "answers"; id: string; item: ToolActivity }
  | { kind: "thought"; id: string; ms: number };

export type Block =
  | { kind: "user"; message: ChatMessage }
  | { kind: "compaction"; marker: CompactionMarker }
  | {
      kind: "assistant";
      id: string;
      author: AssistantAuthor | null;
      segments: Segment[];
      /** When this stretch of agent work began: the prompt, or the end of the reply part before a compaction. */
      since: number | undefined;
      firstAt: number | undefined;
      lastAt: number | undefined;
      tokens: number;
    };

/** Bundles everything between user prompts into one assistant reply. */
type WorkerRuns = Map<string, { items: SubagentItem[]; index: number }>;

function appendToolSegment(
  block: Extract<Block, { kind: "assistant" }>,
  item: ToolActivity,
  runs: WorkerRuns,
) {
  const last = block.segments.at(-1);
  const kind =
    item.name === "subagent" || item.name === "repo_work"
      ? "subagents"
      : "tools";
  // Each repo_work call starts a fresh worker, so only subagents continue a run.
  const runId =
    item.name === "subagent"
      ? (item.subagent?.id ??
        (typeof item.args?.id === "string" ? item.args.id : undefined))
      : undefined;
  const earlier = runId ? runs.get(runId) : undefined;
  if (earlier) {
    // The latest call carries the whole transcript; keep the first task.
    const first = earlier.items[earlier.index];
    earlier.items[earlier.index] = {
      ...item,
      args: (first?.kind === "tool" && first.args) || item.args,
    };
    return false;
  }
  let segmentItems: SubagentItem[];
  if (last?.kind === kind) {
    last.items.push(item);
    segmentItems = last.items;
  } else if (kind === "subagents") {
    segmentItems = [item];
    block.segments.push({ kind, id: item.id, items: segmentItems });
  } else {
    segmentItems = [item];
    block.segments.push({ kind, id: item.id, items: [item] });
  }
  if (runId)
    runs.set(runId, {
      items: segmentItems,
      index: segmentItems.length - 1,
    });
  return true;
}

function appendReplySegment(
  block: Extract<Block, { kind: "assistant" }>,
  item: Exclude<TimelineItem, CompactionMarker>,
  runs: WorkerRuns,
) {
  const last = block.segments.at(-1);
  // Calls now return at once and the worker's reply arrives later as a report; both join the subagent rows.
  if (
    item.kind === "subagent-report" ||
    (item.kind === "tool" &&
      ((item.name === "subagent" &&
        (item.delegation || !item.subagent?.transcript.length)) ||
        (item.name === "repo_work" && item.delegation)))
  ) {
    if (last?.kind === "subagents") last.items.push(item);
    else block.segments.push({ kind: "subagents", id: item.id, items: [item] });
    return true;
  }
  if (item.kind === "message") {
    block.author = item.author ?? block.author;
    if (item.text.trim()) {
      block.tokens += item.tokens ?? 0;
      block.segments.push({
        kind: item.progress ? "progress" : "text",
        id: item.id,
        text: item.text,
      });
    }
  } else if (item.answers?.length) {
    block.segments.push({ kind: "answers", id: item.id, item });
  } else {
    return appendToolSegment(block, item, runs);
  }
  return true;
}

export function toBlocks(items: TimelineItem[]): Block[] {
  const blocks: Block[] = [];
  // Each subagent shows as one row per reply, however many calls continue it.
  let runs: WorkerRuns = new Map();
  let since: number | undefined;
  // When the agent went idle, and the segment index where that thinking belongs.
  let idle: number | undefined;
  let idleAt = 0;
  for (const item of items) {
    if (item.kind === "message" && item.role === "user") {
      blocks.push({ kind: "user", message: item });
      runs = new Map();
      since = item.sentAt;
      idle = idleAfter(idle, item);
      idleAt = 0;
      continue;
    }
    if (item.kind === "compaction") {
      const previous = blocks.at(-1);
      if (previous?.kind === "assistant") since = previous.lastAt ?? since;
      blocks.push({ kind: "compaction", marker: item });
      idle = undefined;
      idleAt = 0;
      continue;
    }
    let block = blocks.at(-1);
    if (block?.kind !== "assistant") {
      block = {
        kind: "assistant",
        id: item.id,
        author: null,
        segments: [],
        since,
        firstAt: undefined,
        lastAt: undefined,
        tokens: 0,
      };
      blocks.push(block);
    }
    const at = activityEnd(item);
    if (at !== undefined) {
      block.firstAt ??= at;
      block.lastAt = Math.max(block.lastAt ?? at, at);
    }
    if (item.kind === "tool") {
      const start = toolStart(item);
      const gap = start !== undefined && idle !== undefined ? start - idle : 0;
      // Thinking precedes any text the model wrote before this call.
      if (gap >= THOUGHT_GRACE_MS)
        block.segments.splice(idleAt, 0, {
          kind: "thought",
          id: `thought:${item.id}`,
          ms: gap,
        });
      idle = idleAfter(idle, item);
    }
    if (!appendReplySegment(block, item, runs)) continue;
    if (item.kind === "subagent-report") idle = idleAfter(idle, item);
    if (item.kind === "tool" || item.kind === "subagent-report")
      idleAt = block.segments.length;
  }
  return blocks;
}

export function lastUserSentAt(blocks: Block[]) {
  return blocks.filter((block) => block.kind === "user").at(-1)?.message.sentAt;
}
