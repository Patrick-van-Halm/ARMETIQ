import { invoke } from "@tauri-apps/api/core";
import { ClipboardPaste, Copy, Link2, Scissors, Trash2 } from "lucide-react";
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
import { InlineError } from "@/components/ui/inline-error";

type Item = { path: string; name: string; dir: boolean };
type Transfer = { action: "copy" | "move"; item: Item };
export type FileChange = { path: string; target: string | null };

export const inPath = (path: string, parent: string) =>
  path === parent || path.startsWith(`${parent}/`);

export function useFileActions({
  sessionId,
  processId,
  readOnly,
  onChange,
}: {
  sessionId: string;
  processId: string;
  readOnly: boolean;
  onChange: (change?: FileChange, destination?: string) => void;
}) {
  const [clipboard, setClipboard] = useState<Transfer>();
  const [deleting, setDeleting] = useState<Item>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<{ message: string; detail: string }>();
  const returnFocus = useRef<HTMLElement | null>(null);

  const transfer = (action: Transfer["action"], item: Item) => {
    setError(undefined);
    setClipboard({ action, item });
  };

  const mutate = async (
    action: Transfer["action"] | "delete",
    item: Item,
    destination?: string,
  ) => {
    if (pending || readOnly) return;
    setError(undefined);
    setPending(
      action === "copy"
        ? "Copying…"
        : action === "move"
          ? "Moving…"
          : "Deleting…",
    );
    try {
      await invoke("mutate_workspace_entry", {
        sessionId,
        processId,
        path: item.path,
        action,
        destination,
      });
      if (action !== "copy") {
        setClipboard((current) =>
          current && inPath(current.item.path, item.path) ? undefined : current,
        );
      }
      const target = destination ? `${destination}/${item.name}` : item.name;
      onChange(
        action === "copy"
          ? undefined
          : { path: item.path, target: action === "delete" ? null : target },
        destination,
      );
    } catch (detail) {
      setError({
        message: `Could not ${action} this ${item.dir ? "folder" : "file"}.`,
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
        !(item.path && (key === "c" || key === "x")) &&
        !(item.dir && key === "v")
      )
        return false;
      if (!pending) {
        if (key === "v") paste(item);
        else transfer(key === "c" ? "copy" : "move", item);
      }
    } else if (item.path && key === "delete") {
      if (!pending && !event.repeat) askDelete(item, event.currentTarget);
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
}: {
  item: Item;
  actions: Actions;
  children: ReactElement;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const osModifier = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+";
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild ref={trigger} aria-haspopup="menu">
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-48"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!actions.deleting) trigger.current?.focus();
        }}
      >
        {!actions.readOnly && (
          <>
            {item.path && (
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
          </>
        )}
        <ContextMenuItem
          disabled={Boolean(actions.pending)}
          onSelect={() => void actions.copyPath(item)}
        >
          <Link2 /> Copy relative path
        </ContextMenuItem>
        {!actions.readOnly && item.path && (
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
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const previous = actions.returnFocus.current;
            if (previous?.isConnected && !pending) previous.focus();
            else focusRoot();
          }}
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
    </>
  );
}
