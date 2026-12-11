import { Folder, Layers, Star, X } from "lucide-react";
import { useState } from "react";
import {
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { RevealLabel } from "@/components/ui/reveal-label";
import { remoteFolder } from "@/display-path";
import { RemoteFolderIcon } from "./remote/remote-folder-icon";
import type { Stack } from "./stack/stack-members";
import { displayPath, folderName } from "./workspace-sidebar";

export type FolderRow = { folder: string; favorite: boolean; stack?: Stack };
export const stackRowPrefix = "stack:";

export function folderRows(
  recents: string[],
  favorites: string[],
  query: string,
  stacks: Stack[] = [],
): FolderRow[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => {
    const value = text.toLowerCase();
    return terms.every((term) => value.includes(term));
  };
  return [
    ...stacks
      .filter((stack) =>
        matches(
          [stack.name, ...stack.members.map(({ path }) => path)].join("\n"),
        ),
      )
      .map((stack) => ({
        folder: `${stackRowPrefix}${stack.id}`,
        favorite: false,
        stack,
      })),
    ...[
      ...favorites.map((folder) => ({ folder, favorite: true })),
      ...recents
        .filter((folder) => !favorites.includes(folder))
        .map((folder) => ({ folder, favorite: false })),
    ].filter(({ folder }) => matches(displayPath(folder))),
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
  accessTimes,
  busy,
  onActivate,
  onOpen,
  onToggleFavorite,
  onRemove,
}: {
  rows: FolderRow[];
  activeFolder: string | null;
  currentPath: string | null;
  accessTimes: Record<string, number>;
  busy: boolean;
  onActivate: (folder: string) => void;
  onOpen: (folder: string) => void;
  onToggleFavorite: (folder: string) => void;
  onRemove: (folder: string) => void;
}) {
  // Relative ages are measured from when the menu opened.
  const [now] = useState(Date.now);
  const row = ({ folder, favorite, stack }: FolderRow) => {
    const path = stack
      ? stack.members.map((member) => folderName(member.path)).join(", ")
      : displayPath(folder);
    const remote = stack ? null : remoteFolder(folder);
    const connection =
      remote &&
      `${remote.kind === "ssh" ? "SSH" : "WSL"} · ${remote.connection}`;
    const current = folder === currentPath;
    const active = folder === activeFolder;
    const accessed = accessTimes[folder];
    const starLabel = `${favorite ? "Remove from" : "Add to"} favorites`;
    return (
      <CommandItem
        key={folder}
        value={folder}
        disabled={busy}
        aria-current={current ? "true" : undefined}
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
        {/* Keyboard users toggle this with Ctrl+D on the active row. */}
        {!stack && (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            aria-label={starLabel}
            className={`group/reveal relative hover:z-10 focus-visible:z-10 pointer-events-auto flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-opacity hover:bg-background/60 ${favorite || active ? "opacity-100" : "opacity-0"} ${favorite ? "text-warning" : "text-muted-foreground hover:text-foreground"}`}
            onPointerDown={(event) => event.preventDefault()}
            onPointerMove={() => onActivate(folder)}
            onClick={(event) => {
              event.stopPropagation();
              onToggleFavorite(folder);
            }}
          >
            <RevealLabel className="pr-9">
              {starLabel}{" "}
              <span className="font-normal text-muted-foreground">Ctrl+D</span>
            </RevealLabel>
            <Star
              aria-hidden="true"
              className={`relative size-4 ${favorite ? "fill-current" : ""}`}
            />
          </button>
        )}
        {/* Keyboard users remove the active row with Shift+Delete. */}
        {!stack && !favorite && (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            aria-label="Remove from recents"
            disabled={busy}
            className={`group/reveal relative hover:z-10 focus-visible:z-10 pointer-events-auto flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-opacity hover:bg-background/60 hover:text-foreground ${active ? "opacity-100" : "opacity-0"}`}
            onPointerDown={(event) => event.preventDefault()}
            onPointerMove={() => onActivate(folder)}
            onClick={(event) => {
              event.stopPropagation();
              onRemove(folder);
            }}
          >
            <RevealLabel className="pr-9">
              Remove from recents{" "}
              <span className="font-normal text-muted-foreground">
                Shift+Delete
              </span>
            </RevealLabel>
            <X aria-hidden="true" className="relative size-4" />
          </button>
        )}
      </CommandItem>
    );
  };

  const stacks = rows.filter((item) => item.stack);
  const favorites = rows.filter((item) => item.favorite);
  const recents = rows.filter((item) => !item.stack && !item.favorite);
  return (
    <CommandList className="max-h-none min-h-0 flex-1 px-0.5 pb-1">
      {stacks.length > 0 && (
        <CommandGroup heading="Stacks" className={headingClass}>
          {stacks.map(row)}
        </CommandGroup>
      )}
      {favorites.length > 0 && (
        <CommandGroup heading="Favorites" className={headingClass}>
          {favorites.map(row)}
        </CommandGroup>
      )}
      {recents.length > 0 && (
        <CommandGroup heading="Recent folders" className={headingClass}>
          {recents.map(row)}
        </CommandGroup>
      )}
    </CommandList>
  );
}
