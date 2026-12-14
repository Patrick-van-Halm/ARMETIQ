import { record, type ToolActivity } from "../engine/pi-events";
import { toWorkspacePath } from "../workspace/files/file-links";
import type { FileDiff } from "../workspace/files/git-changes";

const text = (value: unknown) => (typeof value === "string" ? value : null);

const lines = (value: string) => (value ? value.split("\n") : []);

/** Lines removed and added by one replacement, ignoring unchanged lines at either end. */
function replacementDiff(before: string, after: string) {
  const old = lines(before);
  const next = lines(after);
  let start = 0;
  while (
    start < old.length &&
    start < next.length &&
    old[start] === next[start]
  )
    start++;
  let end = 0;
  while (
    end < old.length - start &&
    end < next.length - start &&
    old[old.length - 1 - end] === next[next.length - 1 - end]
  )
    end++;
  return {
    added: next.length - start - end,
    deleted: old.length - start - end,
  };
}

/** File changes recorded in one edit or write call's arguments. */
function toolChanges({ name, args }: ToolActivity): FileDiff[] {
  const path = text(args?.path);
  if (name === "write") {
    const content = text(args?.content);
    // The previous content is unknown, so a write counts as all added.
    return path && content !== null
      ? [{ path, added: lines(content.replace(/\n$/, "")).length, deleted: 0 }]
      : [];
  }
  if (name !== "edit") return [];
  const edits = Array.isArray(args?.edits) ? args.edits : [args];
  return edits.flatMap((edit: unknown) => {
    const fields = record(edit);
    if (!fields) return [];
    const target = text(fields.path) ?? path;
    const before = text(fields.oldText);
    const after = text(fields.newText);
    return target && before !== null && after !== null
      ? [{ path: target, ...replacementDiff(before, after) }]
      : [];
  });
}

/** Recorded activity, not a snapshot of the current working tree. */
export function replyActivity(items: ToolActivity[], root: string | undefined) {
  const checks: ToolActivity[] = [];
  let lastEdit = 0;
  const files = new Map<string, FileDiff>();
  const visit = (item: ToolActivity) => {
    if (item.name === "check") checks.push(item);
    if (item.status === "Finished") {
      for (const change of toolChanges(item)) {
        lastEdit = Math.max(lastEdit, item.endedAt ?? 0);
        const raw = change.path.replace(/\\/g, "/");
        const path = (root && toWorkspacePath(raw, root)) || raw;
        const total = files.get(path) ?? { path, added: 0, deleted: 0 };
        total.added += change.added;
        total.deleted += change.deleted;
        files.set(path, total);
      }
    }
    for (const child of item.children ?? []) visit(child);
  };
  for (const item of items) visit(item);
  return { files: [...files.values()], checks, lastEdit };
}
