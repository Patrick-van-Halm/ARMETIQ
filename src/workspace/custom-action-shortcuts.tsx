import { FileJson, Star, Terminal } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { ExtendingText } from "@/components/ui/extending-text";
import { desktopPreferences } from "@/settings/desktop-preferences";
import type { ConsoleTask } from "./console/console-task";

export type ActionEntry = { key: string; task: ConsoleTask };
export type ActionShortcuts = { favorites: string[]; recent: string[] };

function shortcutKey(cwd: string) {
  return `armetiq.action-shortcuts:${cwd}`;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item: unknown) => typeof item === "string")
    : [];
}

export function readActionShortcuts(cwd: string | undefined): ActionShortcuts {
  try {
    const value: unknown =
      cwd && JSON.parse(desktopPreferences.read(shortcutKey(cwd)) ?? "null");
    if (value && typeof value === "object") {
      return {
        favorites: "favorites" in value ? strings(value.favorites) : [],
        recent: "recent" in value ? strings(value.recent).slice(0, 5) : [],
      };
    }
  } catch {
    // Ignore damaged preferences without blocking project actions.
  }
  return { favorites: [], recent: [] };
}

export function writeActionShortcuts(cwd: string, value: ActionShortcuts) {
  desktopPreferences.write(shortcutKey(cwd), JSON.stringify(value));
}

export function QuickAction({
  entry,
  onRun,
}: {
  entry: ActionEntry;
  onRun: (entry: ActionEntry) => void;
}) {
  const { task } = entry;
  return (
    <DropdownMenuItem onSelect={() => onRun(entry)}>
      {task.kind === "script" ? (
        <FileJson aria-hidden="true" />
      ) : (
        <Terminal aria-hidden="true" />
      )}
      <ExtendingText
        className={task.kind === "script" ? "min-w-0 font-mono" : "min-w-0"}
      >
        {task.name}
      </ExtendingText>
    </DropdownMenuItem>
  );
}

export function PinnedActions({
  entries,
  shortcuts,
  onRun,
}: {
  entries: ActionEntry[];
  shortcuts: ActionShortcuts;
  onRun: (entry: ActionEntry) => void;
}) {
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const favorites = shortcuts.favorites.flatMap((key) => byKey.get(key) ?? []);
  const recent = shortcuts.recent.flatMap((key) =>
    shortcuts.favorites.includes(key) ? [] : (byKey.get(key) ?? []),
  );
  if (!favorites.length && !recent.length) return null;
  return (
    <>
      {favorites.length > 0 && <DropdownMenuLabel>Favorites</DropdownMenuLabel>}
      {favorites.map((entry) => (
        <QuickAction key={entry.key} entry={entry} onRun={onRun} />
      ))}
      {recent.length > 0 && <DropdownMenuLabel>Recent</DropdownMenuLabel>}
      {recent.map((entry) => (
        <QuickAction key={entry.key} entry={entry} onRun={onRun} />
      ))}
      <DropdownMenuSeparator />
    </>
  );
}

export function ManageFavorites({
  entries,
  favorites,
  onToggle,
}: {
  entries: ActionEntry[];
  favorites: string[];
  onToggle: (key: string) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Star aria-hidden="true" className="mr-2 size-4" /> Manage favorites
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent className="w-56 max-w-[calc(100vw-1rem)]">
            {entries.map(({ key, task }) => {
              const pinned = favorites.includes(key);
              return (
                <DropdownMenuItem
                  key={key}
                  role="menuitemcheckbox"
                  aria-checked={pinned}
                  onSelect={(event) => {
                    event.preventDefault();
                    onToggle(key);
                  }}
                >
                  <Star
                    aria-hidden="true"
                    className={pinned ? "fill-current text-warning" : ""}
                  />
                  <ExtendingText
                    className={
                      task.kind === "script" ? "min-w-0 font-mono" : "min-w-0"
                    }
                  >
                    {task.name}
                  </ExtendingText>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
    </>
  );
}
