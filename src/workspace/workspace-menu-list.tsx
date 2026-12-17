import { Folder, Layers, ListChecks, Pencil, Star, X } from "lucide-react";
import { useState } from "react";
import {
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { displayPath, folderName, remoteFolder } from "@/display-path";
import { RemoteFolderIcon } from "./remote/remote-folder-icon";
import type { Stack } from "./stack/stack-members";
import type { stackHistory } from "./stack-favorites";

type FolderRow = {
  folder: string;
  favorite: boolean;
  recent: boolean;
  accessed: number | undefined;
  stack?: Stack;
};
export const stackRowPrefix = "stack:";

export function folderRows(
  recents: string[],
  favorites: string[],
  accessTimes: Record<string, number>,
  query: string,
  stacks: Stack[],
  history: ReturnType<typeof stackHistory>,
): FolderRow[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => {
    const value = text.toLowerCase();
    return terms.every((term) => value.includes(term));
  };
  const folders = [...new Set([...favorites, ...recents])]
    .filter((folder) => matches(displayPath(folder)))
    .map((folder) => ({
      folder,
      favorite: favorites.includes(folder),
      recent: recents.includes(folder),
      accessed: accessTimes[folder],
    }));
  const saved = stacks
    .filter((stack) =>
      matches(
        [stack.name, ...stack.members.map(({ path }) => path)].join("\n"),
      ),
    )
    .map((stack) => ({
      folder: `${stackRowPrefix}${stack.id}`,
      favorite: history.favorites.includes(stack.id),
      recent: (history.openedAt[stack.id] ?? 0) > 0,
      accessed: history.openedAt[stack.id] || undefined,
      stack,
    }))
    .filter(
      ({ stack, favorite }) =>
        favorite || terms.length > 0 || history.openedAt[stack.id] !== 0,
    );
  // Match visual group order so keyboard selection and removal use the same order.
  return [
    ...folders.filter((row) => row.favorite),
    ...saved.filter((row) => row.favorite),
    ...saved
      .filter((row) => !row.favorite && row.recent)
      .sort((a, b) => (b.accessed ?? 0) - (a.accessed ?? 0)),
    ...folders.filter((row) => !row.favorite),
    ...saved.filter((row) => !row.favorite && !row.recent),
  ];
}

const relativeTime = new Intl.RelativeTimeFormat([], { style: "narrow" });

function lastAccessed(time: number, now: number) {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return relativeTime.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return relativeTime.format(-hours, "hour");
  const days = Math.floor(hours / 24);
  if (days < 7) return relativeTime.format(-days, "day");
  const date = new Date(time);
  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year:
      date.getFullYear() === new Date(now).getFullYear()
        ? undefined
        : "numeric",
  });
}

const headingClass = "**:[[cmdk-group-heading]]:uppercase";

export function WorkspaceMenuList({
  rows,
  activeFolder,
  currentPath,
  busy,
  onActivate,
  onOpen,
  onToggleFavorite,
  onRemove,
  onEdit,
  onRename,
}: {
  rows: FolderRow[];
  activeFolder: string | null;
  currentPath: string | null;
  busy: boolean;
  onActivate: (folder: string) => void;
  onOpen: (folder: string) => void;
  onToggleFavorite: (folder: string) => void;
  onRemove: (folder: string) => void;
  onEdit: (stack: Stack) => void;
  onRename: (stack: Stack) => void;
}) {
  // Relative ages are measured from when the menu opened.
  const [now] = useState(Date.now);
  const row = ({ folder, favorite, recent, accessed, stack }: FolderRow) => {
    const path = stack
      ? stack.members.map((member) => folderName(member.path)).join(", ")
      : displayPath(folder);
    const remote = stack ? null : remoteFolder(folder);
    const connection =
      remote &&
      `${remote.kind === "ssh" ? "SSH" : "WSL"} · ${remote.connection}`;
    const current = folder === currentPath;
    const active = folder === activeFolder;
    const rowAction = (
      label: string,
      shortcut: string,
      Icon: typeof Pencil,
      invoke: () => void,
    ) => (
      <HoverCard
        content={
          <>
            {label}{" "}
            <span className="font-normal text-muted-foreground">
              {shortcut}
            </span>
          </>
        }
        align="end"
      >
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          aria-label={label}
          disabled={busy}
          className={` relative pointer-events-auto flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-opacity hover:bg-background/60 hover:text-foreground ${active ? "opacity-100" : "opacity-0"}`}
          onPointerDown={(event) => event.preventDefault()}
          onPointerMove={() => onActivate(folder)}
          onClick={(event) => {
            event.stopPropagation();
            invoke();
          }}
        >
          <Icon aria-hidden="true" className="size-4" />
        </button>
      </HoverCard>
    );
    const starLabel = `${favorite ? "Remove from" : "Add to"} favorites`;
    return (
      <CommandItem
        key={folder}
        value={folder}
        disabled={busy}
        aria-current={current ? "true" : undefined}
        aria-keyshortcuts={`Control+D${recent && !favorite ? " Shift+Delete" : ""}${stack ? " F2 Alt+E" : ""}`}
        className="gap-2.5 py-1.5 pr-1"
        onSelect={() => onOpen(folder)}
      >
        {stack ? (
          <Layers aria-hidden="true" className="text-primary" />
        ) : remote ? (
          <RemoteFolderIcon kind={remote.kind} />
        ) : (
          <Folder aria-hidden="true" className="text-primary" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {stack ? stack.name : folderName(remote?.path ?? path)}
            {favorite && <span className="sr-only"> (favorite)</span>}
          </span>
          {remote ? (
            <HoverCard content={path}>
              <span className="block truncate font-mono text-[0.7rem] text-muted-foreground">
                {remote.path}
              </span>
            </HoverCard>
          ) : (
            <ExtendingText className="font-mono text-[0.7rem] text-muted-foreground">
              {path}
            </ExtendingText>
          )}
          {connection && (
            <span className="block truncate text-[0.625rem] leading-tight text-muted-foreground/80">
              <span className="sr-only">Remote folder, </span>
              {connection}
            </span>
          )}
        </span>
        {current ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            Current
          </span>
        ) : (
          accessed !== undefined && (
            <HoverCard
              content={`Last opened ${new Date(accessed).toLocaleString()}`}
              align="end"
            >
              <time
                dateTime={new Date(accessed).toISOString()}
                className="shrink-0 text-xs text-muted-foreground"
              >
                {lastAccessed(accessed, now)}
              </time>
            </HoverCard>
          )
        )}
        {stack &&
          rowAction("Edit repositories", "Alt+E", ListChecks, () =>
            onEdit(stack),
          )}
        {stack &&
          // Keyboard users rename the active stack with F2.
          rowAction("Rename stack", "F2", Pencil, () => onRename(stack))}
        {/* Keyboard users toggle this with Ctrl+D on the active row. */}
        <HoverCard
          content={
            <>
              {starLabel}{" "}
              <span className="font-normal text-muted-foreground">Ctrl+D</span>
            </>
          }
          align="end"
        >
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            aria-label={starLabel}
            disabled={busy}
            className={` relative pointer-events-auto flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-opacity hover:bg-background/60 ${favorite || active ? "opacity-100" : "opacity-0"} ${favorite ? "text-warning" : "text-muted-foreground hover:text-foreground"}`}
            onPointerDown={(event) => event.preventDefault()}
            onPointerMove={() => onActivate(folder)}
            onClick={(event) => {
              event.stopPropagation();
              onToggleFavorite(folder);
            }}
          >
            <Star
              aria-hidden="true"
              className={`relative size-4 ${favorite ? "fill-current" : ""}`}
            />
          </button>
        </HoverCard>
        {/* Keyboard users remove the active row with Shift+Delete. */}
        {recent &&
          !favorite &&
          rowAction("Remove from recents", "Shift+Delete", X, () =>
            onRemove(folder),
          )}
      </CommandItem>
    );
  };

  const favorites = rows.filter((item) => item.favorite);
  const recentStacks = rows.filter(
    (item) => item.stack && item.recent && !item.favorite,
  );
  const recents = rows.filter((item) => !item.stack && !item.favorite);
  const savedStacks = rows.filter(
    (item) => item.stack && !item.recent && !item.favorite,
  );
  return (
    <CommandList className="max-h-none min-h-0 flex-1 px-0.5 pb-1">
      {favorites.length > 0 && (
        <CommandGroup heading="Favorites" className={headingClass}>
          {favorites.map(row)}
        </CommandGroup>
      )}
      {recentStacks.length > 0 && (
        <CommandGroup heading="Recent stacks" className={headingClass}>
          {recentStacks.map(row)}
        </CommandGroup>
      )}
      {recents.length > 0 && (
        <CommandGroup heading="Recent folders" className={headingClass}>
          {recents.map(row)}
        </CommandGroup>
      )}
      {savedStacks.length > 0 && (
        <CommandGroup heading="Saved stacks" className={headingClass}>
          {savedStacks.map(row)}
        </CommandGroup>
      )}
    </CommandList>
  );
}
