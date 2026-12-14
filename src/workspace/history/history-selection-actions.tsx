import { Button } from "../../components/ui/button";
import { type ConversationResult, exportConversations } from "./history-state";

export function HistorySelectionActions({
  matches,
  selected,
  ready,
  busy,
  pinned,
  onSelect,
  onRename,
  onTogglePin,
  onChangeArchive,
  run,
}: {
  matches: ConversationResult[];
  selected: ConversationResult[];
  ready: boolean;
  busy: boolean;
  pinned: readonly string[];
  onSelect: (ids: string[]) => void;
  onRename: (item: ConversationResult) => void;
  onTogglePin: (id: string) => void;
  onChangeArchive: (action: "archive" | "restore") => Promise<void>;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const allSelected = selected.length === matches.length && selected.length > 0;
  const single = selected.length === 1 ? selected[0] : undefined;
  const archive = selected.every((item) => !item.archived);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="ghost"
        disabled={busy || !matches.length}
        onClick={() => onSelect(allSelected ? [] : matches.map(({ id }) => id))}
      >
        {allSelected ? "Clear selection" : "Select all"}
      </Button>
      <span className="text-xs text-muted-foreground" aria-live="polite">
        {selected.length} selected
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || !selected.length}
        onClick={() =>
          void run(async () => {
            await exportConversations(
              selected.map(({ checkoutKey, id }) => ({ checkoutKey, id })),
            );
          })
        }
      >
        Export Markdown
      </Button>
      {ready && (archive || selected.every((item) => item.archived)) && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            void run(() => onChangeArchive(archive ? "archive" : "restore"))
          }
        >
          {archive ? "Archive" : "Restore"}
        </Button>
      )}
      {single && (
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => onRename(single)}
          >
            Rename
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => onTogglePin(single.id)}
          >
            {pinned.includes(single.id) ? "Unpin" : "Pin"}
          </Button>
        </>
      )}
    </div>
  );
}
