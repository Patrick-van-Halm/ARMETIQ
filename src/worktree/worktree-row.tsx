import {
  Archive,
  Ellipsis,
  GitBranch,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { HoverCard } from "@/components/ui/hover-card";
import { RevealLabel } from "@/components/ui/reveal-label";
import { Button } from "../components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import type { CheckoutSessions } from "../engine/pi-events";
import type { WorktreeEdit, WorktreeRemoval } from "./pi-worktrees";

const revealClass =
  "group/reveal relative hover:z-10 focus-visible:z-10 opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 focus-visible:opacity-100";

export function WorktreeRow({
  checkout,
  path,
  folder,
  label,
  current,
  main,
  editable,
  canSwitch,
  onNewSession,
  canArchiveAll,
  onArchiveAll,
  onEdit,
  onRemove,
}: {
  checkout: CheckoutSessions;
  path: string;
  folder: string;
  label: string;
  current: boolean;
  main: boolean;
  editable: boolean;
  canSwitch: boolean;
  onNewSession: () => void;
  canArchiveAll: boolean;
  onArchiveAll: () => void;
  onEdit: (target: WorktreeEdit) => void;
  onRemove: (target: WorktreeRemoval) => void;
}) {
  const { branch, worktreeAction: action } = checkout;
  const missing = action === "cleanup";
  const removable = current ? undefined : action;
  const removal: WorktreeRemoval | undefined = removable && {
    root: checkout.root,
    path,
    label,
    action: removable,
    branch,
    // Empty sessions are hidden in the sidebar, so leave them out of the count.
    sessions: checkout.sessions.filter(({ empty }) => !empty).length,
  };
  const remove = () => removal && onRemove(removal);

  if (missing)
    return (
      <HoverCard content={`Folder missing: ${path}`}>
        <div className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground">
          <TriangleAlert
            aria-hidden="true"
            className="size-3.5 shrink-0 text-warning"
          />
          <span className="min-w-0 flex-1 truncate">
            {label}
            <span className="sr-only"> (folder missing)</span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            aria-haspopup="dialog"
            aria-label={`Clean up missing worktree ${label}`}
            disabled={!canSwitch}
            onClick={remove}
            className="h-6 px-2"
          >
            Clean up
          </Button>
        </div>
      </HoverCard>
    );

  const removeLabel = `Delete worktree ${label}`;
  const canEdit = editable && !main && branch;
  const actions = (canEdit ? 1 : 0) + (removable ? 1 : 0);
  const archiveAll = (
    <>
      <Archive aria-hidden="true" />
      Archive all sessions
    </>
  );
  // The open worktree stays listed so users learn why it cannot be deleted yet.
  const deletable = !main && action === "delete";
  const deleteItem = deletable && {
    disabled: !removal || !canSwitch,
    onSelect: remove,
    className: "text-destructive focus:text-destructive",
    children: (
      <>
        <Trash2 aria-hidden="true" />
        {current ? "Switch away to delete" : "Delete worktree"}
      </>
    ),
  };

  // Right-click, Shift+F10, and the Menu key open the same actions as More actions.
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="group/row relative flex min-w-0 items-center rounded-md transition-colors hover:bg-accent/60">
          <HoverCard
            content={`New session in ${label}${current ? " (Ctrl+N)" : ""}\nNext worktree: Ctrl+Tab\nBranch: ${branch ?? "none"}\n${path}`}
          >
            <button
              type="button"
              aria-label={`New session in ${label}`}
              disabled={!canSwitch}
              onClick={onNewSession}
              aria-keyshortcuts={current ? "Control+N Shift+F10" : "Shift+F10"}
              className={`group/checkout flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium transition-colors group-hover/row:text-foreground focus-visible:-outline-offset-2 disabled:cursor-default disabled:opacity-60 ${current ? "text-foreground" : "text-muted-foreground"}`}
            >
              <GitBranch aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {actions > 0 && (
                // Reserves room for the overlaid actions so the label truncates before them.
                <span
                  aria-hidden="true"
                  className={`hidden shrink-0 group-hover/row:block group-has-[:focus-visible]/row:block ${actions === 2 ? "w-12" : "w-6"}`}
                />
              )}
              <Plus
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground opacity-50 transition-opacity group-hover/row:opacity-100 group-focus-visible/checkout:opacity-100"
              />
            </button>
          </HoverCard>
          {actions > 0 && (
            // Keeps the + aligned with rows that have no actions, such as Main.
            <div className="absolute top-1/2 right-14 flex -translate-y-1/2">
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={`size-6 focus-visible:ring-inset focus-visible:ring-offset-0 disabled:hidden [&_svg]:size-3.5 ${revealClass}`}
                  aria-label={`${removal ? "Rename or delete" : "Rename"} worktree ${label}`}
                  aria-haspopup="dialog"
                  disabled={!canSwitch}
                  onClick={() =>
                    onEdit({
                      root: checkout.root,
                      branch,
                      folder,
                      label,
                      removal,
                    })
                  }
                >
                  <RevealLabel className="pr-8">
                    {removal ? "Rename or delete" : "Rename"}
                  </RevealLabel>
                  <Pencil aria-hidden="true" className="relative" />
                </Button>
              )}
              {removable && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={`size-6 hover:text-destructive focus-visible:ring-inset focus-visible:ring-offset-0 disabled:hidden [&_svg]:size-3.5 ${revealClass}`}
                  aria-label={removeLabel}
                  aria-haspopup="dialog"
                  disabled={!canSwitch}
                  onClick={remove}
                >
                  <RevealLabel className="pr-8">Delete worktree</RevealLabel>
                  <Trash2 aria-hidden="true" className="relative" />
                </Button>
              )}
            </div>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`More actions for ${label}`}
                className="group/reveal relative shrink-0 hover:z-10 focus-visible:z-10 [&_svg]:size-3.5"
              >
                <RevealLabel className="pr-9">More actions</RevealLabel>
                <Ellipsis aria-hidden="true" className="relative" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuItem
                disabled={!canArchiveAll}
                onSelect={onArchiveAll}
              >
                {archiveAll}
              </DropdownMenuItem>
              {deleteItem && <DropdownMenuItem {...deleteItem} />}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem disabled={!canArchiveAll} onSelect={onArchiveAll}>
          {archiveAll}
        </ContextMenuItem>
        {deleteItem && <ContextMenuItem {...deleteItem} />}
      </ContextMenuContent>
    </ContextMenu>
  );
}
