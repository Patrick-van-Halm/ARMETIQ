import type { GraphContextItem } from "../workspace/code-graph/graph-context";

/** Appends what was selected in a pane, such as graph nodes or browser marks, to a message. */
export function formatDiscussContext(
  draft: string,
  { source, items }: { source: string; items: GraphContextItem[] },
) {
  if (!items.length) return draft;
  const list = items
    .map(
      ({ label, detail }, index) =>
        `${index + 1}. ${label}${detail ? `\n${detail.replace(/^/gm, "   ")}` : ""}`,
    )
    .join("\n");
  return `${draft.trim()}\n\n---\nSelected in ${source}:\n${list}`;
}
