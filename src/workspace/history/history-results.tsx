import { Button } from "../../components/ui/button";
import { displayPath, folderName } from "../../display-path";
import type { ConversationResult } from "./history-state";

function resultLocation(result: ConversationResult) {
  if (!result.root) return "Unavailable checkout";
  const root = displayPath(result.root);
  return result.root !== result.mainRoot && result.mainRoot
    ? `${result.stackName ?? folderName(displayPath(result.mainRoot))} · ${folderName(root)}`
    : (result.stackName ?? root);
}

export function HistoryResults({
  items,
  selected,
  pinned,
  disabled,
  canRestore,
  onOpen,
  onToggleSelection,
  onRestore,
}: {
  items: ConversationResult[];
  selected: string[] | null;
  pinned: readonly string[];
  disabled: (item: ConversationResult) => boolean;
  canRestore: (item: ConversationResult) => boolean;
  onOpen: (item: ConversationResult) => void;
  onToggleSelection: (id: string) => void;
  onRestore: (item: ConversationResult) => void;
}) {
  return (
    <ul className="divide-y divide-border">
      {items.map((item) => (
        <li
          key={`${item.checkoutKey}:${item.id}`}
          className="flex min-w-0 items-center gap-2"
        >
          {selected && (
            <input
              type="checkbox"
              aria-label={`Select ${item.title}`}
              checked={selected.includes(item.id)}
              onChange={() => onToggleSelection(item.id)}
              className="ml-2 size-4 accent-primary"
            />
          )}
          <button
            type="button"
            className="min-w-0 flex-1 rounded-md p-2 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={disabled(item)}
            onClick={() => onOpen(item)}
          >
            <span className="flex min-w-0 items-baseline gap-2 text-sm font-medium">
              <span className="truncate">{item.title}</span>
              {item.archived && (
                <span className="shrink-0 text-xs font-normal text-muted-foreground">
                  Archived
                </span>
              )}
              {pinned.includes(item.id) && (
                <span className="shrink-0 text-xs font-normal text-muted-foreground">
                  Pinned
                </span>
              )}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {resultLocation(item)}
            </span>
            {item.excerpt && (
              <span className="block truncate text-xs text-muted-foreground">
                {item.excerpt}
              </span>
            )}
          </button>
          {canRestore(item) && (
            <Button size="sm" variant="ghost" onClick={() => onRestore(item)}>
              Restore
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
