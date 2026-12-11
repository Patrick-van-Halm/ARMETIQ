import { invoke } from "@tauri-apps/api/core";
import { cn } from "cn";
import {
  ChevronRight,
  Ellipsis,
  File,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers,
} from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { InlineError } from "@/components/ui/inline-error";
import {
  FileActionFeedback,
  FileActionMenu,
  type FileChange,
  inPath,
  openFileMenu,
  useFileActions,
} from "./file-actions";
import { DiffStat, diffTotals, type FileDiff } from "./git-changes";
import { dragMention, dropMention, mentionToken } from "./mention-drag";

/** `project` marks a stack repository listed at the top level. */
type Entry = { name: string; dir: boolean; project?: boolean };
type Listing = { entries?: Entry[]; error?: string };
type Row = Entry & { path: string; depth: number };
type Ghost = { label: string; x: number; y: number };
const rootRow = { path: "", name: "Workspace root", dir: true, depth: 0 };
// Nothing can be created or pasted beside a stack's projects.
const stackRootRow = { ...rootRow, name: "Stack projects", dir: false };

const join = (parent: string, name: string) =>
  parent ? `${parent}/${name}` : name;

const ancestors = (file: string | null) => {
  const parts = file?.split("/").slice(0, -1) ?? [];
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
};

/** Pointer drag from a row to the composer; returns the ghost to draw. */
function useRowDrag() {
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const start = useRef<{ x: number; y: number; row: Row } | null>(null);
  const dragged = useRef(false);

  const onPointerDown = (row: Row) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    start.current = { x: event.clientX, y: event.clientY, row };
    dragged.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const from = start.current;
    if (!from) return;
    const at = { x: event.clientX, y: event.clientY };
    if (!dragged.current && Math.hypot(at.x - from.x, at.y - from.y) < 5)
      return;
    dragged.current = true;
    setGhost({ label: from.row.name, ...at });
    dragMention(at);
  };
  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    const from = start.current;
    start.current = null;
    if (!from || !dragged.current) return;
    setGhost(null);
    dragMention(null);
    dropMention([mentionToken(from.row.path, from.row.dir)], {
      x: event.clientX,
      y: event.clientY,
    });
  };
  const onPointerCancel = () => {
    start.current = null;
    setGhost(null);
    dragMention(null);
  };
  /** True once for the click that ends a drag, so it does not open the row. */
  const consumeDrag = () => {
    const was = dragged.current;
    dragged.current = false;
    return was;
  };
  return {
    ghost,
    consumeDrag,
    handlers: (row: Row) => ({
      onPointerDown: onPointerDown(row),
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    }),
  };
}

export function FileTree({
  workspaceRoot,
  refresh,
  openFile,
  onOpenFile,
  readOnly,
  onChange,
  changes,
  stack,
}: {
  workspaceRoot: string;
  /** List each stack repository as a top-level project folder. */
  stack: boolean;
  /** Uncommitted Git changes, shown as line counts beside rows. */
  changes: FileDiff[];
  /** Changes to reload every expanded folder. */
  refresh: number;
  openFile: string | null;
  onOpenFile: (path: string) => void;
  readOnly: boolean;
  onChange: (change?: FileChange) => void;
}) {
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const drag = useRowDrag();
  const top = stack ? stackRootRow : rootRow;
  const rootButton = useRef<HTMLButtonElement>(null);
  const requests = useRef(new Map<string, symbol>());
  const actions = useFileActions({
    workspaceRoot,
    readOnly,
    onOpenFile: (path) => {
      if (rootButton.current) onOpenFile(path);
    },
    onChange: (change, destination) => {
      if (!rootButton.current) {
        onChange();
        return;
      }
      if (change) {
        for (const path of requests.current.keys()) {
          if (inPath(path, change.path)) requests.current.delete(path);
        }
        setListings((current) =>
          Object.fromEntries(
            Object.entries(current).filter(
              ([path]) => !inPath(path, change.path),
            ),
          ),
        );
      }
      setExpanded((current) => {
        const next = new Set(
          [...current].filter((path) => !change || !inPath(path, change.path)),
        );
        if (destination) next.add(destination);
        return next;
      });
      onChange(change);
    },
  });

  const load = useCallback(
    (path: string) => {
      const token = Symbol();
      requests.current.set(path, token);
      const finish = (listing: Listing) => {
        if (requests.current.get(path) !== token) return;
        requests.current.delete(path);
        setListings((current) => ({ ...current, [path]: listing }));
      };
      void invoke<Entry[]>("list_workspace_dir", {
        workspaceRoot,
        path,
      }).then(
        (entries) => finish({ entries }),
        (error: unknown) => finish({ error: String(error) }),
      );
    },
    [workspaceRoot],
  );

  const reload = useEffectEvent(() => {
    for (const path of ["", ...expanded]) load(path);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh is the trigger; expanding loads its own folder.
  useEffect(() => reload(), [load, refresh]);

  // Expand the folders above a file opened from outside the tree, such as an agent link.
  const [revealed, setRevealed] = useState<string | null>(null);
  if (openFile !== revealed) {
    setRevealed(openFile);
    const dirs = ancestors(openFile);
    setExpanded((current) => new Set([...current, ...dirs]));
  }
  const loadAncestors = useEffectEvent((file: string | null) => {
    for (const dir of ancestors(file)) if (!listings[dir]?.entries) load(dir);
  });
  useEffect(() => loadAncestors(openFile), [openFile]);

  const toggle = (path: string, open = !expanded.has(path)) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(path);
      else next.delete(path);
      return next;
    });
    if (open && !expanded.has(path)) load(path);
  };

  const rows: Row[] = [];
  const collect = (parent: string, depth: number) => {
    for (const entry of listings[parent]?.entries ?? []) {
      const path = join(parent, entry.name);
      rows.push({ ...entry, path, depth });
      if (entry.dir && expanded.has(path)) collect(path, depth + 1);
    }
  };
  collect("", 0);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, row: Row) => {
    if (actions.onShortcut(event, row)) return;
    if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      event.preventDefault();
      openFileMenu(event.currentTarget);
      return;
    }
    const items = [
      ...(event.currentTarget
        .closest("nav")
        ?.querySelectorAll<HTMLElement>("[data-tree-row]") ?? []),
    ];
    const index = items.indexOf(event.currentTarget);
    const focus = (at: number) => items[at]?.focus();
    if (event.key === "ArrowDown") focus(index + 1);
    else if (event.key === "ArrowUp") focus(index - 1);
    else if (row.path && event.key === "ArrowRight" && row.dir)
      toggle(row.path, true);
    else if (
      row.path &&
      event.key === "ArrowLeft" &&
      row.dir &&
      expanded.has(row.path)
    )
      toggle(row.path, false);
    else if (row.path && event.key === "m" && !event.ctrlKey && !event.metaKey)
      dropMention([mentionToken(row.path, row.dir)]);
    else return;
    event.preventDefault();
  };

  const root = listings[""];
  if (root?.error)
    return (
      <div className="p-3">
        <InlineError
          compact
          message="Could not list files in this folder."
          detail={root.error}
          action={{ label: "Try again", onClick: () => load("") }}
        />
      </div>
    );
  if (!root)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Loading files…
      </p>
    );
  return (
    <nav aria-label="Workspace files" className="px-1.5 py-1.5">
      <div className="mb-1 flex items-center gap-0.5">
        <FileActionMenu
          item={top}
          actions={actions}
          hoverContent={
            readOnly ? "SSH workspace (read-only)" : `${top.name} actions`
          }
        >
          <button
            ref={rootButton}
            type="button"
            data-tree-row=""
            aria-label={`${top.name} actions`}
            aria-keyshortcuts={
              readOnly ? "Shift+F10" : "Shift+F10 Control+V Meta+V"
            }
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={(event) => openFileMenu(event.currentTarget)}
            onKeyDown={(event) => onKeyDown(event, top)}
          >
            <span className="min-w-0 flex-1 truncate">{top.name}</span>
            {readOnly && (
              <span className="shrink-0 font-normal">Read-only</span>
            )}
            <Ellipsis aria-hidden="true" className="size-4 shrink-0" />
          </button>
        </FileActionMenu>
        {!readOnly &&
          !stack &&
          (["new-file", "new-folder"] as const).map((kind) => {
            const Icon = kind === "new-file" ? FilePlus : FolderPlus;
            const label = kind === "new-file" ? "New file" : "New folder";
            return (
              <HoverCard
                key={kind}
                content={`${label} in the workspace root\nRight-click a folder to add inside it.`}
                align="end"
              >
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={label}
                  disabled={Boolean(actions.pending)}
                  onClick={(event) =>
                    actions.askName(kind, rootRow, event.currentTarget)
                  }
                >
                  <Icon aria-hidden="true" />
                </Button>
              </HoverCard>
            );
          })}
      </div>
      <FileActionFeedback
        actions={actions}
        focusRoot={() => rootButton.current?.focus()}
      />
      {!rows.length && (
        <p className="p-4 text-sm text-muted-foreground">
          This folder is empty.
        </p>
      )}
      {rows.map((row) => {
        const open = expanded.has(row.path);
        const failed = row.dir && open && listings[row.path]?.error;
        const Icon = row.project
          ? Layers
          : row.dir
            ? open
              ? FolderOpen
              : Folder
            : File;
        const current = row.path === openFile;
        // A folder shows the total of the changed files inside it.
        const changed = changes.filter((file) =>
          row.dir
            ? file.path.startsWith(`${row.path}/`)
            : file.path === row.path,
        );
        const diff = changed.length > 0 && diffTotals(changed);
        return (
          <div key={row.path}>
            <FileActionMenu
              item={row}
              actions={actions}
              hoverContent={`${row.path}\nActions: right-click or Shift+F10\nDrag into the prompt or press M to mention`}
            >
              <button
                type="button"
                data-tree-row=""
                aria-keyshortcuts={
                  readOnly
                    ? "Shift+F10 M"
                    : `Shift+F10 M F2 Control+C Meta+C Control+X Meta+X Delete${row.dir ? " Control+V Meta+V" : ""}`
                }
                aria-expanded={row.dir ? open : undefined}
                aria-current={current ? "page" : undefined}
                style={{ paddingLeft: `${0.375 + row.depth * 0.75}rem` }}
                className={cn(
                  "relative flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-sm text-muted-foreground select-none hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  current &&
                    "bg-accent font-medium text-foreground hover:bg-accent",
                )}
                {...drag.handlers(row)}
                onClick={() => {
                  if (drag.consumeDrag()) return;
                  if (row.dir) toggle(row.path);
                  else onOpenFile(row.path);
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
                        ? "text-sky-400/80"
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
      })}
      {drag.ghost && (
        <span
          aria-hidden="true"
          className="pointer-events-none fixed z-50 flex items-center gap-1 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-lg"
          style={{ left: drag.ghost.x + 12, top: drag.ghost.y + 8 }}
        >
          @{drag.ghost.label}
        </span>
      )}
    </nav>
  );
}
