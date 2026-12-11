import { Folder } from "lucide-react";
import { type KeyboardEvent, useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { ExtendingText } from "@/components/ui/extending-text";
import { displayPath } from "../../display-path";
import { folderName } from "../workspace-sidebar";
import { memberKey, type StackMember, targetLabel } from "./stack-members";

function moveInList(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      '[role="checkbox"]:not(:disabled)',
    ),
  ];
  const index = items.findIndex((item) => item === event.target);
  if (index < 0) return;
  event.preventDefault();
  const step = event.key === "ArrowDown" ? 1 : -1;
  items[(index + step + items.length) % items.length]?.focus();
}

export function StackRepoList({
  repos,
  selected,
  full,
  onToggle,
}: {
  repos: StackMember[];
  selected: Set<string>;
  full: boolean;
  onToggle: (key: string) => void;
}) {
  const rowId = useId();
  if (!repos.length)
    return (
      <p className="text-sm text-muted-foreground">
        No recent folders yet. Add your repositories below.
      </p>
    );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the checkboxes inside this list
    <div // aislop-ignore-line jsx-a11y/no-static-element-interactions -- arrow keys move between the checkboxes inside this list
      onKeyDown={moveInList}
      className="max-h-64 divide-y divide-border overflow-auto rounded-md border border-border"
    >
      {repos.map((repo, index) => {
        const key = memberKey(repo);
        const checked = selected.has(key);
        return (
          <label
            key={key}
            htmlFor={`${rowId}-${index}`}
            className="flex min-w-0 cursor-pointer items-center gap-2.5 px-2.5 py-1.5 hover:bg-accent/60 has-disabled:cursor-default has-disabled:opacity-50"
          >
            <Checkbox
              id={`${rowId}-${index}`}
              data-stack-repo=""
              checked={checked}
              disabled={!checked && full}
              onCheckedChange={() => onToggle(key)}
            />
            <Folder
              aria-hidden="true"
              className="size-4 shrink-0 text-primary"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {folderName(repo.path)}
              </span>
              <ExtendingText className="font-mono text-[0.7rem] text-muted-foreground">
                {repo.target.kind === "local"
                  ? displayPath(repo.path)
                  : `${targetLabel(repo.target)} · ${repo.path}`}
              </ExtendingText>
            </span>
          </label>
        );
      })}
    </div>
  );
}
