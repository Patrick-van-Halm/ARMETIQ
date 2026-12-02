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
import { InlineError } from "../components/ui/inline-error";
import { errorText } from "../engine/pi-events";
import {
  favoriteFolders,
  folderAccessTimes,
  forgetFolder,
  recentFolders,
  toggleFavorite,
} from "./recent-folders";
import type { Stack } from "./stack/stack-members";
import { useAnchoredPosition } from "./use-anchored-position";
import { WorkspaceMenuActions } from "./workspace-menu-actions";
import {
  folderRows,
  stackRowPrefix,
  WorkspaceMenuList,
} from "./workspace-menu-list";

export function WorkspaceMenu({
  anchor,
  currentPath,
  openFolder,
  onOpenRemote,
  onOpenStacks,
  onOpenStack,
  onClose,
  closing,
  onExited,
}: {
  anchor: HTMLElement;
  currentPath: string | null;
  openFolder: (folder: string) => Promise<string | null>;
  onOpenRemote: () => void;
  onOpenStacks: () => void;
  onOpenStack: (id: string) => Promise<string | null>;
  onClose: () => void;
  closing: boolean;
  onExited: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [folders, setFolders] = useState(recentFolders);
  const [favorites, setFavorites] = useState(favoriteFolders);
  const [accessTimes, setAccessTimes] = useState(folderAccessTimes);
  const [stacks, setStacks] = useState<Stack[]>([]);
  const [query, setQuery] = useState("");
  const [activeFolder, setActiveFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    message: string;
    folder: string | null;
  } | null>(null);

  useAnchoredPosition(menu, anchor);

  // The menu stays mounted while it animates out, so reopening must reset it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: also reset when the menu moves to another anchor
  useLayoutEffect(() => {
    if (closing) return;
    // aislop-ignore-next-line react/set-state-in-effect -- the menu stays mounted while animating out, so reopening resets it
    setFolders(recentFolders());
    setFavorites(favoriteFolders());
    setAccessTimes(folderAccessTimes());
    setQuery("");
    setActiveFolder(null);
    setFailure(null);
    search.current?.focus({ preventScroll: true });
  }, [anchor, closing]);

  useEffect(() => {
    if (closing) return;
    let current = true;
    void invoke<Stack[]>("list_stacks").then(
      (items) => {
        if (current) setStacks(items);
      },
      (error) => {
        if (current)
          setFailure({
            message: errorText(error, "Could not load saved stacks."),
            folder: null,
          });
      },
    );
    return () => {
      current = false;
    };
  }, [closing]);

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
    const stackId = folder.startsWith(stackRowPrefix)
      ? folder.slice(stackRowPrefix.length)
      : null;
    const message = await (stackId ? onOpenStack(stackId) : openFolder(folder));
    if (message) {
      setFailure({ message, folder: stackId ? null : folder });
      setBusy(false);
    } else {
      setBusy(false);
      onClose();
    }
  }

  async function browseLocal() {
    if (busy) return;
    setBusy(true);
    setFailure(null);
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
    if (message) {
      setFailure({ message, folder: null });
      setBusy(false);
    } else {
      setBusy(false);
      onClose();
    }
  }

  function openRemote() {
    if (busy) return;
    onClose();
    onOpenRemote();
  }

  function newStack() {
    if (busy) return;
    onClose();
    onOpenStacks();
  }

  const rows = folderRows(folders, favorites, query, stacks);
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
    if (folder.startsWith(stackRowPrefix)) return;
    setActiveFolder(folder);
    setFavorites(toggleFavorite(folder));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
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
        else newStack();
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
      aria-label="Open folder"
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
            accessTimes={accessTimes}
            busy={busy}
            onActivate={setActiveFolder}
            onOpen={(folder) => void open(folder)}
            onToggleFavorite={toggleActiveFavorite}
          />
        ) : (
          <p role="status" className="px-3 py-3 text-sm text-muted-foreground">
            {query.trim()
              ? "No folders match your search."
              : "Folders you open will appear here."}
          </p>
        )}
      </Command>
      {failure && (
        <div className="shrink-0 px-2 pb-2">
          <InlineError
            compact
            message={failure.message}
            action={
              failure.folder
                ? {
                    label: "Remove from list",
                    onClick: () => {
                      if (failure.folder) forgetFolder(failure.folder);
                      setFolders(recentFolders());
                      setFavorites(favoriteFolders());
                      setActiveFolder(null);
                      setFailure(null);
                      search.current?.focus();
                    },
                  }
                : undefined
            }
          />
        </div>
      )}
      <span role="status" className="sr-only">
        {busy ? "Opening folder…" : ""}
      </span>
      <WorkspaceMenuActions
        busy={busy}
        onLocal={() => void browseLocal()}
        onRemote={openRemote}
        onNewStack={newStack}
      />
    </div>
  );
}
