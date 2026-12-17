import { invoke } from "@tauri-apps/api/core";
import {
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Command, CommandInput } from "@/components/ui/command";
import { HoverCard } from "@/components/ui/hover-card";
import { Button } from "../components/ui/button";
import { errorText } from "../engine/pi-events";
import { needsGitInit } from "./git-init-prompt";
import {
  clearRecentFolders,
  forgetFolder,
  relocateFolder,
  removeRecentFolder,
  toggleFavorite,
} from "./recent-folders";
import type { Stack } from "./stack/stack-members";
import {
  clearRecentStacks,
  forgetRecentStack,
  toggleStackFavorite,
} from "./stack-favorites";
import { useAnchoredPosition } from "./use-anchored-position";
import { useWorkspaceMenuData } from "./use-workspace-menu-data";
import { WorkspaceMenuActions } from "./workspace-menu-actions";
import {
  folderRows,
  stackRowPrefix,
  WorkspaceMenuList,
} from "./workspace-menu-list";
import {
  type MenuFailure,
  WorkspaceMenuNotices,
} from "./workspace-menu-notices";
import { WorkspaceMenuRename } from "./workspace-menu-rename";

export function WorkspaceMenu({
  anchor,
  currentPath,
  openFolder,
  onOneOff,
  onOpenRemote,
  onOpenStacks,
  onOpenStack,
  onClose,
  closing,
  onExited,
}: {
  anchor: HTMLElement;
  currentPath: string | null;
  openFolder: (folder: string, initGit?: boolean) => Promise<string | null>;
  onOneOff: () => void;
  onOpenRemote: () => void;
  onOpenStacks: (stack: Stack | "new") => void;
  onOpenStack: (id: string) => Promise<string | null>;
  onClose: () => void;
  closing: boolean;
  onExited: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [editingStack, setEditingStack] = useState<Stack | null>(null);
  const [activeFolder, setActiveFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<MenuFailure | null>(null);
  const [gitInit, setGitInit] = useState<string | null>(null);
  const {
    folders,
    favorites,
    accessTimes,
    stacks,
    setStacks,
    stackPreferences,
    setStackPreferences,
    refreshFolders,
  } = useWorkspaceMenuData(anchor, closing, (message) =>
    setFailure({ message, folder: null }),
  );

  useAnchoredPosition(menu, anchor);

  // biome-ignore lint/correctness/useExhaustiveDependencies: also reset when the menu moves to another anchor
  useLayoutEffect(() => {
    if (closing) return;
    // aislop-ignore-next-line react/set-state-in-effect -- the menu stays mounted while animating out, so reopening resets it
    setEditingStack(null);
    setQuery("");
    setActiveFolder(null);
    setFailure(null);
    setGitInit(null);
  }, [anchor, closing]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus when the menu moves to another anchor
  useLayoutEffect(() => {
    if (!closing && !editingStack)
      search.current?.focus({ preventScroll: true });
  }, [anchor, closing, editingStack]);

  const finishWithoutAnimation = useEffectEvent(() => {
    if (!menu.current?.getAnimations().length) onExited();
  });
  useEffect(() => {
    if (closing) finishWithoutAnimation();
  }, [closing]);

  const dismissOutside = useEffectEvent((event: PointerEvent) => {
    if (
      !busy &&
      !closing &&
      event.target instanceof Node &&
      !menu.current?.contains(event.target) &&
      !anchor.contains(event.target)
    )
      onClose();
  });
  useEffect(() => {
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, []);

  async function open(folder: string) {
    if (busy) return;
    if (folder === currentPath) {
      onClose();
      anchor.focus();
      return;
    }
    setBusy(true);
    setFailure(null);
    setGitInit(null);
    const stackId = folder.startsWith(stackRowPrefix)
      ? folder.slice(stackRowPrefix.length)
      : null;
    const message = await (stackId ? onOpenStack(stackId) : openFolder(folder));
    finish(message, stackId ? null : folder, true);
  }

  /** Closes after a successful open, or shows why it failed. */
  function finish(
    message: string | null,
    folder: string | null,
    listed: boolean,
  ) {
    setBusy(false);
    if (!message) onClose();
    else if (folder && needsGitInit(message)) setGitInit(folder);
    else setFailure({ message, folder: listed ? folder : null });
  }

  async function initializeGit() {
    if (busy || !gitInit) return;
    setBusy(true);
    const message = await openFolder(gitInit, true);
    setGitInit(null);
    finish(message, null, false);
    if (message) search.current?.focus();
  }

  function cancelGitInit() {
    setGitInit(null);
    search.current?.focus();
  }

  function removeRecent(folder: string) {
    const index = rows.findIndex((row) => row.folder === folder);
    const next = rows[index + 1] ?? rows[index - 1];
    const stack = rows[index]?.stack;
    if (busy) return;
    if (stack) {
      setStackPreferences(forgetRecentStack(stack.id));
    } else {
      removeRecentFolder(folder);
      refreshFolders();
    }
    setActiveFolder(next?.folder ?? null);
  }

  function clearRecents() {
    clearRecentFolders();
    setStackPreferences(clearRecentStacks());
    refreshFolders();
    setActiveFolder(null);
    search.current?.focus();
  }

  async function browseLocal(previous?: string) {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    setGitInit(null);
    let folder: string | null;
    try {
      folder = await invoke<string | null>("browse_workspace_folder");
    } catch (error) {
      setFailure({
        message: errorText(error, "Could not browse for a folder."),
        folder: null,
      });
      setBusy(false);
      return;
    }
    if (folder === null) {
      setBusy(false);
      return;
    }
    const message = await openFolder(folder);
    if (previous) {
      if (!message) relocateFolder(previous, folder);
      if (message) {
        setFailure({ message, folder: previous });
        setBusy(false);
        return;
      }
    }
    finish(message, folder, false);
  }

  function openRemote() {
    if (busy) return;
    onClose();
    onOpenRemote();
  }

  function setupStack(stack: Stack | "new") {
    if (busy) return;
    onClose();
    onOpenStacks(stack);
  }

  function startRename(stack: Stack) {
    if (busy) return;
    setFailure(null);
    setGitInit(null);
    setActiveFolder(`${stackRowPrefix}${stack.id}`);
    setEditingStack(stack);
  }

  function cancelRename() {
    setEditingStack(null);
    setFailure(null);
  }

  async function renameStack(name: string) {
    if (!editingStack || busy) return;
    const { id, name: expectedName } = editingStack;
    setBusy(true);
    setFailure(null);
    try {
      const saved = await invoke<Pick<Stack, "id" | "name">>("rename_stack", {
        id,
        expectedName,
        name,
      });
      setStacks(
        (items) =>
          items
            ?.map((stack) =>
              stack.id === saved.id ? { ...stack, name: saved.name } : stack,
            )
            .sort((a, b) => a.name.localeCompare(b.name)) ?? null,
      );
      // Keep the renamed row visible, even if it was hidden from recents.
      setQuery((value) => (value.trim() ? saved.name : ""));
      setEditingStack(null);
    } catch (error) {
      setFailure({
        message: errorText(error, "Could not rename the saved stack."),
        folder: null,
      });
    } finally {
      setBusy(false);
    }
  }

  const rows = folderRows(
    folders,
    favorites,
    accessTimes,
    query,
    stacks ?? [],
    stackPreferences,
  );
  const chosenIndex = rows.findIndex((row) => row.folder === activeFolder);
  // Starting on the current folder makes Down, Enter return to the previous one.
  const activeIndex = !rows.length
    ? -1
    : chosenIndex >= 0
      ? chosenIndex
      : query.trim()
        ? 0
        : Math.max(
            0,
            rows.findIndex((row) => row.folder === currentPath),
          );
  const activeRow = rows[activeIndex];

  function toggleActiveFavorite(folder: string) {
    if (busy) return;
    const stack = rows.find((row) => row.folder === folder)?.stack;
    setActiveFolder(folder);
    if (stack) setStackPreferences(toggleStackFavorite(stack.id));
    else {
      toggleFavorite(folder);
      refreshFolders();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    if (editingStack) {
      if (key === "escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) cancelRename();
      }
      return;
    }
    if (key === "e" && event.altKey && !busy && activeRow?.stack) {
      event.preventDefault();
      event.stopPropagation();
      setupStack(activeRow.stack);
      return;
    }
    if (key === "f2" && !busy && activeRow?.stack) {
      event.preventDefault();
      event.stopPropagation();
      startRename(activeRow.stack);
      return;
    }
    if (
      key === "delete" &&
      event.shiftKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      !busy &&
      activeRow?.recent &&
      !activeRow.favorite
    ) {
      event.preventDefault();
      removeRecent(activeRow.folder);
      return;
    }
    if (!event.altKey && !event.metaKey) {
      if (key === "d" && event.ctrlKey) {
        event.preventDefault();
        if (activeRow) toggleActiveFavorite(activeRow.folder);
        return;
      }
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      if (key === "l" || key === "r" || key === "s") {
        event.preventDefault();
        if (key === "l") void browseLocal();
        else if (key === "r") openRemote();
        else setupStack("new");
        return;
      }
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      // Keep app shortcuts from replacing the menu while a folder is opening.
      if (busy) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (key === "escape") {
      event.preventDefault();
      if (busy) return;
      if (gitInit) {
        cancelGitInit();
        return;
      }
      if (query) {
        setQuery("");
        setActiveFolder(null);
        search.current?.focus();
        return;
      }
      onClose();
      anchor.focus();
    }
  }

  return (
    // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- menu keyboard navigation bubbles up from the search input and rows
    <div
      ref={menu}
      role="dialog"
      aria-label={editingStack ? "Rename stack" : "Open folder or stack"}
      aria-busy={busy}
      inert={closing}
      onAnimationEnd={(event) => {
        if (closing && event.target === event.currentTarget) onExited();
      }}
      className={`workspace-menu ${closing ? "workspace-menu-closing" : ""} fixed z-50 flex max-h-[min(28rem,calc(100dvh-1rem))] w-96 max-w-[calc(100vw-1rem)] flex-col rounded-lg border border-border bg-card shadow-2xl`}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (
          !busy &&
          next instanceof Node &&
          !event.currentTarget.contains(next) &&
          !anchor.contains(next)
        )
          onClose();
      }}
    >
      {editingStack ? (
        <WorkspaceMenuRename
          initialName={editingStack.name}
          busy={busy}
          error={failure?.message ?? null}
          onSave={(name) => void renameStack(name)}
          onCancel={cancelRename}
        />
      ) : (
        <Command
          shouldFilter={false}
          loop
          value={activeRow?.folder ?? ""}
          onValueChange={setActiveFolder}
          className="min-h-0 flex-1 rounded-none! bg-transparent p-0"
        >
          <CommandInput
            ref={search}
            aria-label="Search folders and stacks"
            aria-keyshortcuts="Control+D Shift+Delete F2 Alt+E"
            placeholder="Search folders and stacks…"
            readOnly={busy}
            value={query}
            onValueChange={(value) => {
              setQuery(value);
              setActiveFolder(null);
            }}
          />
          {rows.length > 0 ? (
            <WorkspaceMenuList
              rows={rows}
              activeFolder={activeRow?.folder ?? null}
              currentPath={currentPath}
              busy={busy}
              onActivate={setActiveFolder}
              onOpen={(folder) => void open(folder)}
              onToggleFavorite={toggleActiveFavorite}
              onRemove={removeRecent}
              onEdit={setupStack}
              onRename={startRename}
            />
          ) : (
            <p
              role="status"
              className="px-3 py-3 text-sm text-muted-foreground"
            >
              {stacks === null
                ? "Loading saved stacks…"
                : query.trim()
                  ? "No folders or stacks match your search."
                  : "Folders and stacks you open will appear here."}
            </p>
          )}
        </Command>
      )}
      <WorkspaceMenuNotices
        busy={busy}
        failure={editingStack ? null : failure}
        gitInit={gitInit}
        onInitGit={() => void initializeGit()}
        onCancelGitInit={cancelGitInit}
        onForgetFolder={(folder) => {
          forgetFolder(folder);
          refreshFolders();
          setActiveFolder(null);
          setFailure(null);
          search.current?.focus();
        }}
        onLocate={(folder) => void browseLocal(folder)}
      />
      {!editingStack &&
        (folders.length > 0 ||
          Object.values(stackPreferences.openedAt).some(
            (time) => time > 0,
          )) && (
          <div className="flex justify-end px-2 pb-1">
            <HoverCard content="Keeps favorites; clears only the recent list">
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={clearRecents}
              >
                Clear recents
              </Button>
            </HoverCard>
          </div>
        )}
      <span role="status" className="sr-only">
        {busy ? (editingStack ? "Renaming stack…" : "Opening workspace…") : ""}
      </span>
      {!editingStack && (
        <WorkspaceMenuActions
          busy={busy}
          onLocal={() => void browseLocal()}
          onRemote={openRemote}
          onOneOff={onOneOff}
          onNewStack={() => setupStack("new")}
        />
      )}
    </div>
  );
}
