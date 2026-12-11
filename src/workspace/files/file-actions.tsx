import { invoke } from "@tauri-apps/api/core";
import {
  ClipboardPaste,
  Copy,
  FilePlus,
  FolderPlus,
  Link2,
  Pencil,
  Scissors,
  Trash2,
} from "lucide-react";
import { type KeyboardEvent, type ReactElement, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HoverCard } from "@/components/ui/hover-card";
import { InlineError } from "@/components/ui/inline-error";
import { EntryNameDialog, type Naming } from "./entry-name-dialog";
import { moveFileDrafts } from "./file-draft";

/** `project` marks a stack repository, which can't be moved, renamed or deleted here. */
type Item = { path: string; name: string; dir: boolean; project?: boolean };
const movable = (item: Item) => Boolean(item.path && !item.project);
type Transfer = { action: "copy" | "move"; item: Item };
export type FileChange = { path: string; target: string | null };

/** Progress text and the verb used in errors, per backend action. */
const ACTIONS = {
  copy: ["Copying…", "copy"],
  move: ["Moving…", "move"],
  delete: ["Deleting…", "delete"],
  rename: ["Renaming…", "rename"],
  "new-file": ["Creating…", "create"],
  "new-folder": ["Creating…", "create"],
} as const;
type Action = keyof typeof ACTIONS;

export const inPath = (path: string, parent: string) =>
  path === parent || path.startsWith(`${parent}/`);

const join = (parent: string, name: string) =>
  parent ? `${parent}/${name}` : name;
const parentOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));

export function useFileActions({
  workspaceRoot,
  readOnly,
  onChange,
  onOpenFile,
}: {
  workspaceRoot: string;
  readOnly: boolean;
  onChange: (change?: FileChange, destination?: string) => void;
  onOpenFile: (path: string) => void;
}) {
  const [clipboard, setClipboard] = useState<Transfer>();
  const [deleting, setDeleting] = useState<Item>();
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
    if (pending || readOnly) return;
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
      const target =
        action === "delete"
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
    Boolean(!readOnly && !pending && clipboard && item.dir);
  const paste = (item: Item) => {
    if (clipboard && canPaste(item)) {
      void mutate(clipboard.action, clipboard.item, item.path);
    }
  };
  const askDelete = (item: Item, trigger: HTMLElement | null) => {
    returnFocus.current = trigger;
    setDeleting(item);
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
  const onShortcut = (event: KeyboardEvent<HTMLElement>, item: Item) => {
    if (event.defaultPrevented || readOnly || event.altKey || event.shiftKey)
      return false;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (
        !(movable(item) && (key === "c" || key === "x")) &&
        !(item.dir && key === "v")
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
    onShortcut,
  };
}

type Actions = ReturnType<typeof useFileActions>;

/** Anchor a menu opened from the keyboard or the root button to its trigger. */
export function openFileMenu(trigger: HTMLElement) {
  const { left, bottom } = trigger.getBoundingClientRect();
  trigger.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: left,
      clientY: bottom,
    }),
  );
}

export function FileActionMenu({
  item,
  actions,
  children,
  hoverContent,
}: {
  item: Item;
  actions: Actions;
  children: ReactElement;
  hoverContent?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const osModifier = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+";
  return (
    <ContextMenu>
      <HoverCard content={hoverContent} side="right">
        <ContextMenuTrigger asChild ref={trigger} aria-haspopup="menu">
          {children}
        </ContextMenuTrigger>
      </HoverCard>
      <ContextMenuContent
        className="w-48"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!actions.deleting && !actions.naming) trigger.current?.focus();
        }}
      >
        {!actions.readOnly && (
          <>
            {movable(item) && (
              <>
                <ContextMenuItem
                  disabled={Boolean(actions.pending)}
                  onSelect={() => actions.transfer("copy", item)}
                >
                  <Copy /> Copy
                  <ContextMenuShortcut>{osModifier}C</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={Boolean(actions.pending)}
                  onSelect={() => actions.transfer("move", item)}
                >
                  <Scissors /> Cut
                  <ContextMenuShortcut>{osModifier}X</ContextMenuShortcut>
                </ContextMenuItem>
              </>
            )}
            {item.dir && (
              <ContextMenuItem
                disabled={!actions.canPaste(item)}
                onSelect={() => actions.paste(item)}
              >
                <ClipboardPaste /> Paste
                <ContextMenuShortcut>{osModifier}V</ContextMenuShortcut>
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            {/* The root row already has New file and New folder buttons. */}
            {item.dir && item.path && (
              <>
                <ContextMenuItem
                  disabled={Boolean(actions.pending)}
                  onSelect={() =>
                    actions.askName("new-file", item, trigger.current)
                  }
                >
                  <FilePlus /> New file…
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={Boolean(actions.pending)}
                  onSelect={() =>
                    actions.askName("new-folder", item, trigger.current)
                  }
                >
                  <FolderPlus /> New folder…
                </ContextMenuItem>
              </>
            )}
            {movable(item) && (
              <ContextMenuItem
                disabled={Boolean(actions.pending)}
                onSelect={() =>
                  actions.askName("rename", item, trigger.current)
                }
              >
                <Pencil /> Rename…
                <ContextMenuShortcut>F2</ContextMenuShortcut>
              </ContextMenuItem>
            )}
            {movable(item) && <ContextMenuSeparator />}
          </>
        )}
        <ContextMenuItem
          disabled={Boolean(actions.pending)}
          onSelect={() => void actions.copyPath(item)}
        >
          <Link2 /> Copy relative path
        </ContextMenuItem>
        {!actions.readOnly && movable(item) && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={Boolean(actions.pending)}
              variant="destructive"
              onSelect={() => actions.askDelete(item, trigger.current)}
            >
              <Trash2 /> Delete…
              <ContextMenuShortcut>Delete</ContextMenuShortcut>
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function FileActionFeedback({
  actions,
  focusRoot,
}: {
  actions: Actions;
  focusRoot: () => void;
}) {
  const { clipboard, deleting, error, pending } = actions;
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    const previous = actions.returnFocus.current;
    if (previous?.isConnected && !pending) previous.focus();
    else focusRoot();
  };
  return (
    <>
      <div
        role="status"
        className="px-2 text-xs break-all text-muted-foreground not-empty:py-1"
      >
        {pending ??
          (clipboard && `Ready to ${clipboard.action}: ${clipboard.item.path}`)}
      </div>
      {error && (
        <div className="px-1 py-1.5">
          <InlineError
            compact
            {...error}
            action={{ label: "Dismiss", onClick: actions.dismissError }}
          />
        </div>
      )}
      <Dialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) actions.setDeleting(undefined);
        }}
      >
        <DialogContent
          showCloseButton={false}
          role="alertdialog"
          onCloseAutoFocus={restoreFocus}
        >
          <DialogHeader>
            <DialogTitle>
              Delete {deleting?.dir ? "folder" : "file"} permanently?
            </DialogTitle>
            <DialogDescription className="break-all">
              <span className="font-medium text-foreground">
                {deleting?.path}
              </span>
              {deleting?.dir
                ? " and all its contents will be permanently deleted."
                : " will be permanently deleted."}{" "}
              This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (!deleting) return;
                actions.setDeleting(undefined);
                void actions.mutate("delete", deleting);
              }}
            >
              Delete permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <EntryNameDialog
        naming={actions.naming}
        onCancel={() => actions.setNaming(undefined)}
        onSubmit={({ kind, item }, name) => {
          actions.setNaming(undefined);
          void actions.mutate(kind, item, name);
        }}
        onCloseAutoFocus={restoreFocus}
      />
    </>
  );
}
