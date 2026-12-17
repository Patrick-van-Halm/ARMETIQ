import { invoke } from "@tauri-apps/api/core";
import { type KeyboardEvent, useRef, useState } from "react";
import type { Naming } from "./entry-name-dialog";
import { dirtyFilePaths, moveFileDrafts, pendingFilePaths } from "./file-draft";

/** `project` marks a stack repository, which can't be moved, renamed or deleted here. */
export type Item = {
  path: string;
  name: string;
  dir: boolean;
  project?: boolean;
  /** Stack files can be edited, but tree operations require a repository. */
  stackFile?: boolean;
  readOnly?: boolean;
};
export const movable = (item: Item) => Boolean(item.path && !item.project);
type Transfer = { action: "copy" | "move"; item: Item };
export type FileChange = { path: string; target: string | null };

/** Progress text and the verb used in errors, per backend action. */
const ACTIONS = {
  copy: ["Copying…", "copy"],
  move: ["Moving…", "move"],
  trash: ["Deleting…", "delete"],
  delete: ["Deleting…", "delete"],
  rename: ["Renaming…", "rename"],
  "new-file": ["Creating…", "create"],
  "new-folder": ["Creating…", "create"],
} as const;
type Action = keyof typeof ACTIONS;

// Must match the backend's RECYCLE_UNAVAILABLE message.
const RECYCLE_UNAVAILABLE =
  "Windows could not move this entry to the Recycle Bin.";

export const inPath = (path: string, parent: string) =>
  path === parent || path.startsWith(`${parent}/`);

const join = (parent: string, name: string) =>
  parent ? `${parent}/${name}` : name;
const parentOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));

export function useFileActions({
  workspaceRoot,
  stack,
  readOnly,
  onChange,
  onOpenFile,
}: {
  workspaceRoot: string;
  stack: boolean;
  readOnly: boolean;
  onChange: (change?: FileChange, destination?: string) => void;
  onOpenFile: (path: string) => void;
}) {
  const [clipboard, setClipboard] = useState<Transfer>();
  const [deleting, setDeleting] = useState<{
    item: Item;
    permanent: boolean;
  }>();
  const [naming, setNaming] = useState<Naming>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<{ message: string; detail: string }>();
  const returnFocus = useRef<HTMLElement | null>(null);

  const transfer = (action: Transfer["action"], item: Item) => {
    setError(undefined);
    setClipboard({ action, item });
  };

  /** Runs a backend file action; `destination` is a folder, or a name for rename and new entries. */
  const mutate = async (action: Action, item: Item, destination?: string) => {
    if (pending || readOnly || item.readOnly) return;
    const removesEntry = action === "trash" || action === "delete";
    if (removesEntry || action === "rename" || action === "move") {
      const match = (path: string) => inPath(path, item.path);
      if (
        pendingFilePaths(workspaceRoot).some(match) ||
        (removesEntry && dirtyFilePaths(workspaceRoot).some(match))
      ) {
        setError({
          message: "Save or revert changes in this file or folder first.",
          detail: item.path,
        });
        return;
      }
    }
    setError(undefined);
    setPending(ACTIONS[action][0]);
    try {
      await invoke("mutate_workspace_entry", {
        workspaceRoot,
        path: item.path,
        action,
        destination,
      });
      if (action === "new-file" || action === "new-folder") {
        onChange(undefined, item.path);
        if (action === "new-file" && destination)
          onOpenFile(join(item.path, destination));
        return;
      }
      if (action === "copy") {
        onChange(undefined, destination);
        return;
      }
      setClipboard((current) =>
        current && inPath(current.item.path, item.path) ? undefined : current,
      );
      const target = removesEntry
        ? null
        : action === "rename"
          ? join(parentOf(item.path), destination ?? "")
          : join(destination ?? "", item.name);
      if (target !== null) moveFileDrafts(workspaceRoot, item.path, target);
      onChange(
        { path: item.path, target },
        action === "move" ? destination : undefined,
      );
    } catch (detail) {
      if (action === "trash" && detail === RECYCLE_UNAVAILABLE) {
        setDeleting({ item, permanent: true });
        return;
      }
      const creating = action === "new-file" || action === "new-folder";
      const kind = creating
        ? action.slice("new-".length)
        : item.dir
          ? "folder"
          : "file";
      setError({
        message: `Could not ${ACTIONS[action][1]} ${creating ? "the" : "this"} ${kind}.`,
        detail: String(detail),
      });
    } finally {
      setPending(undefined);
    }
  };

  const canPaste = (item: Item) =>
    Boolean(
      !readOnly &&
        !item.readOnly &&
        !pending &&
        clipboard &&
        item.dir &&
        (!stack ||
          (item.path &&
            item.path.split("/", 1)[0] ===
              clipboard.item.path.split("/", 1)[0])),
    );
  const paste = (item: Item) => {
    if (clipboard && canPaste(item)) {
      void mutate(clipboard.action, clipboard.item, item.path);
    }
  };
  const askDelete = (item: Item, trigger: HTMLElement | null) => {
    returnFocus.current = trigger;
    setDeleting({ item, permanent: false });
  };
  const askName = (
    kind: Naming["kind"],
    item: Item,
    trigger: HTMLElement | null,
  ) => {
    returnFocus.current = trigger;
    setError(undefined);
    setNaming({ kind, item });
  };
  const copyPath = async (item: Item) => {
    try {
      await navigator.clipboard.writeText(item.path || ".");
      setError(undefined);
    } catch (detail) {
      setError({
        message: "Could not copy the relative path.",
        detail: String(detail),
      });
    }
  };
  const locatePath = async (item: Item, reveal: boolean) => {
    try {
      const absolute = await invoke<string>("workspace_file_location", {
        workspaceRoot,
        path: item.path,
        reveal,
      });
      if (!reveal) await navigator.clipboard.writeText(absolute);
      setError(undefined);
    } catch (detail) {
      setError({
        message: reveal
          ? "Could not reveal this path."
          : "Could not copy the absolute path.",
        detail: String(detail),
      });
    }
  };
  const onShortcut = (event: KeyboardEvent<HTMLElement>, item: Item) => {
    if (
      event.defaultPrevented ||
      readOnly ||
      item.readOnly ||
      item.stackFile ||
      event.altKey ||
      event.shiftKey
    )
      return false;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (
        !(movable(item) && (key === "c" || key === "x")) &&
        !(key === "v" && canPaste(item))
      )
        return false;
      if (!pending) {
        if (key === "v") paste(item);
        else transfer(key === "c" ? "copy" : "move", item);
      }
    } else if (movable(item) && key === "delete") {
      if (!pending && !event.repeat) askDelete(item, event.currentTarget);
    } else if (movable(item) && key === "f2") {
      if (!pending) askName("rename", item, event.currentTarget);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  return {
    readOnly,
    clipboard,
    deleting,
    setDeleting,
    naming,
    setNaming,
    askName,
    pending,
    error,
    dismissError: () => setError(undefined),
    returnFocus,
    transfer,
    mutate,
    canPaste,
    paste,
    askDelete,
    copyPath,
    locatePath,
    onShortcut,
  };
}

export type Actions = ReturnType<typeof useFileActions>;
