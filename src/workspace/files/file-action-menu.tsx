import {
  ClipboardPaste,
  Copy,
  FilePlus,
  FolderOpen,
  FolderPlus,
  Link2,
  Pencil,
  Scissors,
  Trash2,
} from "lucide-react";
import { type ReactElement, useRef } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { HoverCard } from "@/components/ui/hover-card";
import { type Actions, type Item, movable } from "./file-actions";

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
  const readOnly = actions.readOnly || item.readOnly || item.stackFile;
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
        {!readOnly && (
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
        <ContextMenuItem onSelect={() => void actions.locatePath(item, false)}>
          <Copy /> Copy absolute path
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void actions.locatePath(item, true)}>
          <FolderOpen /> Reveal in file explorer
        </ContextMenuItem>
        {!readOnly && movable(item) && (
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
