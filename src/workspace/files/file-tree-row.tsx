import { cn } from "cn";
import { ChevronRight, File, Folder, FolderOpen, Layers } from "lucide-react";
import type { KeyboardEvent } from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { FileActionMenu } from "./file-action-menu";
import type { Actions } from "./file-actions";
import type { useRowDrag } from "./file-tree-drag";
import { DiffStat } from "./git-changes";

/** `project` marks a stack repository listed at the top level. */
export type Entry = {
  name: string;
  dir: boolean;
  project?: boolean;
  readOnly?: boolean;
};
export type Row = Entry & { path: string; depth: number };

export function FileTreeRow({
  row,
  open,
  current,
  unsaved,
  failed,
  diff,
  actions,
  drag,
  onActivate,
  onKeyDown,
}: {
  row: Row;
  open: boolean;
  current: boolean;
  unsaved: boolean;
  failed: boolean;
  diff: { added: number; deleted: number } | false;
  actions: Actions;
  drag: ReturnType<typeof useRowDrag>;
  onActivate: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>, row: Row) => void;
}) {
  const Icon = row.project
    ? Layers
    : row.dir
      ? open
        ? FolderOpen
        : Folder
      : File;
  return (
    <div>
      <FileActionMenu
        item={row}
        actions={actions}
        hoverContent={`${row.path}${row.readOnly ? " (read-only)" : ""}\nActions: right-click or Shift+F10\nDrag into the prompt or press M to mention`}
      >
        <button
          type="button"
          data-tree-row=""
          aria-keyshortcuts={
            row.readOnly
              ? "Shift+F10 M"
              : `Shift+F10 M F2 Control+C Meta+C Control+X Meta+X Delete${row.dir ? " Control+V Meta+V" : ""}`
          }
          aria-expanded={row.dir ? open : undefined}
          aria-current={current ? "page" : undefined}
          style={{ paddingLeft: `${0.375 + row.depth * 0.75}rem` }}
          className={cn(
            "relative flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-sm text-muted-foreground select-none hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            current && "bg-accent font-medium text-foreground hover:bg-accent",
          )}
          {...drag.handlers(row)}
          onClick={() => {
            if (drag.consumeDrag()) return;
            onActivate();
          }}
          onKeyDown={(event) => onKeyDown(event, row)}
        >
          {Array.from({ length: row.depth }, (_, level) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: guides are positional.
              key={level}
              aria-hidden="true"
              className="absolute inset-y-0 w-px bg-muted-foreground/25"
              style={{ left: `calc(${0.375 + level * 0.75}rem + 7px)` }}
            />
          ))}
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              !row.dir && "invisible",
              open && "rotate-90",
            )}
          />
          <Icon
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0",
              row.project
                ? "text-primary"
                : row.dir
                  ? "text-primary/80"
                  : "text-muted-foreground",
              current && !row.dir && "text-foreground",
            )}
          />
          <span
            className={cn(
              "truncate",
              row.dir && "text-foreground",
              row.project && "font-medium",
            )}
          >
            {row.name}
          </span>
          {unsaved && (
            <HoverCard content="Unsaved">
              <span className="size-1.5 shrink-0 rounded-full bg-primary">
                <span className="sr-only">Unsaved</span>
              </span>
            </HoverCard>
          )}
          {diff && (
            <DiffStat
              added={diff.added}
              deleted={diff.deleted}
              className="ml-auto pl-1"
            />
          )}
        </button>
      </FileActionMenu>
      {failed && (
        <p
          className="py-1 pr-2 text-xs text-destructive"
          style={{ paddingLeft: `${2.375 + row.depth * 0.75}rem` }}
        >
          Could not open this {row.project ? "project" : "folder"}.
        </p>
      )}
    </div>
  );
}
