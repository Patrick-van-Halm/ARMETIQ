import { ChevronRight, GitBranch } from "lucide-react";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { displayPath } from "./display-path";
import type { Model } from "./engine/pi-workspace-state";
import type { RunConsoleTask } from "./workspace/console/console-task";
import { WorkspaceActions } from "./workspace/workspace-actions";
import { folderName } from "./workspace/workspace-sidebar";

export function AppHeader({
  title,
  state,
  onRunTask,
}: {
  title: string;
  state: Model;
  onRunTask: RunConsoleTask;
}) {
  const { workspace } = state;
  const project = workspace?.stackName ?? folderName(workspace?.mainRoot ?? "");
  const branch =
    workspace?.branch ?? (workspace?.stackName ? "Stack" : "no branch");
  const checkoutPath = displayPath(workspace?.root ?? "");
  const selectedPath = displayPath(workspace?.selectedPath ?? "");
  const checkoutDetails =
    selectedPath === checkoutPath
      ? checkoutPath
      : `${checkoutPath}\nSelected folder: ${selectedPath}`;
  return (
    <header className="@container flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
      {workspace && (
        <div className="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground @sm:flex">
          {workspace.stackRepos ? (
            <HoverCard
              content={[project, ...workspace.stackRepos.map(displayPath)].join(
                "\n",
              )}
            >
              <span className="max-w-20 truncate font-medium @lg:max-w-36">
                {project}
              </span>
            </HoverCard>
          ) : (
            <ExtendingText className="max-w-20 font-medium @lg:max-w-36">
              {project}
            </ExtendingText>
          )}
          <ChevronRight aria-hidden="true" className="size-3" />
          <span className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 font-mono text-[0.7rem]">
            <GitBranch aria-hidden="true" className="size-3" />
            <HoverCard content={`${branch}\n${checkoutDetails}`}>
              <span className="max-w-20 truncate @lg:max-w-40">{branch}</span>
            </HoverCard>
          </span>
          {workspace.linked && (
            <span className="shrink-0 rounded border border-border px-1.5 py-0.5">
              worktree
            </span>
          )}
          <ChevronRight aria-hidden="true" className="size-3" />
        </div>
      )}
      <h1 className="mr-auto min-w-0 text-sm font-semibold">
        <ExtendingText>{title}</ExtendingText>
      </h1>
      <WorkspaceActions
        key={workspace?.mainRoot}
        project={workspace?.mainRoot}
        cwd={workspace?.root}
        onRunTask={onRunTask}
      />
    </header>
  );
}
