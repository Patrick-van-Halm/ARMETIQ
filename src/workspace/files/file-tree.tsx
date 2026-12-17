import { invoke } from "@tauri-apps/api/core";
import { Ellipsis, FilePlus, FolderPlus } from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { InlineError } from "@/components/ui/inline-error";
import { FileActionFeedback } from "./file-action-feedback";
import { FileActionMenu, openFileMenu } from "./file-action-menu";
import { type FileChange, inPath, useFileActions } from "./file-actions";
import { useDirtyFilePaths } from "./file-draft";
import {
  fileStateReady,
  readFileStorage,
  subscribeFileState,
  writeFileStorage,
} from "./file-storage";
import { useRowDrag } from "./file-tree-drag";
import { type Entry, FileTreeRow, type Row } from "./file-tree-row";
import { diffTotals, type FileDiff } from "./git-changes";
import { dropMention, mentionToken } from "./mention-drag";

type Listing = { entries?: Entry[]; error?: string };
const rootRow = { path: "", name: "Workspace root", dir: true, depth: 0 };
// Nothing can be created or pasted beside a stack's projects.
const stackRootRow = { ...rootRow, name: "Projects and files", dir: false };

const join = (parent: string, name: string) =>
  parent ? `${parent}/${name}` : name;

const ancestors = (file: string | null) => {
  const parts = file?.split("/").slice(0, -1) ?? [];
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
};

export function FileTree({
  workspaceRoot,
  refresh,
  openFile,
  onOpenFile,
  readOnly,
  onChange,
  changes,
  stack,
  stackMember,
}: {
  workspaceRoot: string;
  /** List each stack repository as a top-level project folder. */
  stack: boolean;
  stackMember: string | null;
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
  const expansionKey = `armetiq:file-folders:${workspaceRoot}`;
  const [expanded, setExpanded] = useState(
    () => new Set(readFileStorage<string[]>(expansionKey, [])),
  );
  const ready = useSyncExternalStore(
    subscribeFileState,
    fileStateReady,
    fileStateReady,
  );
  const [hydrated, setHydrated] = useState(ready);
  if (ready && !hydrated) {
    setHydrated(true);
    setExpanded(
      (current) =>
        new Set([...readFileStorage<string[]>(expansionKey, []), ...current]),
    );
  }
  useEffect(() => {
    if (ready) void writeFileStorage(expansionKey, [...expanded]);
  }, [expansionKey, expanded, ready]);
  const dirty = useDirtyFilePaths(workspaceRoot);
  const drag = useRowDrag();
  const base = stackMember ?? "";
  const memberEntry = stackMember
    ? listings[""]?.entries?.find((entry) => entry.name === stackMember)
    : undefined;
  const top: Row = stackMember
    ? {
        ...rootRow,
        path: stackMember,
        name: stackMember,
        project: true,
        readOnly: !memberEntry || Boolean(memberEntry.readOnly),
      }
    : stack
      ? stackRootRow
      : rootRow;
  const rootReadOnly = readOnly || Boolean(top.readOnly);
  const rootButton = useRef<HTMLButtonElement>(null);
  const requests = useRef(new Map<string, symbol>());
  const actions = useFileActions({
    workspaceRoot,
    stack,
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
          [...current].flatMap((path) => {
            if (!change || !inPath(path, change.path)) return [path];
            if (change.target === null) return [];
            return [`${change.target}${path.slice(change.path.length)}`];
          }),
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
    for (const path of new Set(["", base, ...expanded])) load(path);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh is the trigger; expanding loads its own folder.
  useEffect(() => reload(), [load, refresh, ready]);

  // Expand the folders above a file opened from outside the tree, such as an agent link.
  const [revealed, setRevealed] = useState<string | null>(null);
  if (openFile !== revealed) {
    setRevealed(openFile);
    const dirs = ancestors(openFile).filter((dir) => dir !== base);
    setExpanded((current) => new Set([...current, ...dirs]));
  }
  const loadAncestors = useEffectEvent((file: string | null) => {
    for (const dir of ancestors(file)) {
      if (dir !== base && !listings[dir]?.entries) load(dir);
    }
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
  const collect = (
    parent: string,
    depth: number,
    inheritedReadOnly: boolean,
    insideStackFiles = false,
  ) => {
    for (const entry of listings[parent]?.entries ?? []) {
      const path = join(parent, entry.name);
      const rowReadOnly = inheritedReadOnly || Boolean(entry.readOnly);
      const stackFile =
        insideStackFiles || (stack && !parent && !entry.project);
      rows.push({ ...entry, path, depth, readOnly: rowReadOnly, stackFile });
      if (entry.dir && expanded.has(path))
        collect(path, depth + 1, rowReadOnly, stackFile);
    }
  };
  collect(base, 0, rootReadOnly);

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

  const failedPath = listings[""]?.error ? "" : base;
  const root = listings[base];
  const listError = listings[failedPath]?.error;
  if (listError)
    return (
      <div className="p-3">
        <InlineError
          compact
          message="Could not list files in this folder."
          detail={listError}
          action={{ label: "Try again", onClick: () => load(failedPath) }}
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
            rootReadOnly ? `${top.name} (read-only)` : `${top.name} actions`
          }
        >
          <button
            ref={rootButton}
            type="button"
            data-tree-row=""
            aria-label={`${top.name} actions`}
            aria-keyshortcuts={
              rootReadOnly || !top.dir
                ? "Shift+F10"
                : "Shift+F10 Control+V Meta+V"
            }
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={(event) => openFileMenu(event.currentTarget)}
            onKeyDown={(event) => onKeyDown(event, top)}
          >
            <span className="min-w-0 flex-1 truncate">{top.name}</span>
            {rootReadOnly && (
              <span className="shrink-0 font-normal">Read-only</span>
            )}
            <Ellipsis aria-hidden="true" className="size-4 shrink-0" />
          </button>
        </FileActionMenu>
        {!rootReadOnly &&
          top.dir &&
          (["new-file", "new-folder"] as const).map((kind) => {
            const Icon = kind === "new-file" ? FilePlus : FolderPlus;
            const label = kind === "new-file" ? "New file" : "New folder";
            return (
              <HoverCard
                key={kind}
                content={`${label} in ${stackMember ?? "the workspace root"}\nRight-click a folder to add inside it.`}
                align="end"
              >
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={label}
                  disabled={Boolean(actions.pending)}
                  onClick={(event) =>
                    actions.askName(kind, top, event.currentTarget)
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
        const current = row.path === openFile;
        // A folder shows the total of the changed files inside it.
        const changed = changes.filter((file) =>
          row.dir
            ? file.path.startsWith(`${row.path}/`)
            : file.path === row.path,
        );
        const diff = changed.length > 0 && diffTotals(changed);
        return (
          <FileTreeRow
            key={row.path}
            row={row}
            open={open}
            current={current}
            unsaved={dirty.includes(row.path)}
            failed={Boolean(failed)}
            diff={diff}
            actions={actions}
            drag={drag}
            onActivate={() =>
              row.dir ? toggle(row.path) : onOpenFile(row.path)
            }
            onKeyDown={onKeyDown}
          />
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
