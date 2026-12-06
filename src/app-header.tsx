import { ChevronRight, GitBranch } from "lucide-react";
import { displayPath } from "./display-path";
import type { Model } from "./engine/pi-workspace-state";
import type { RunConsoleTask } from "./workspace/console/console-task";
import { WorkspaceActions } from "./workspace/workspace-actions";
import { folderName } from "./workspace/workspace-sidebar";

function engineStatus({ listener, operation, session }: Model) {
  if (listener === "failed")
    return { label: "Pi engine status unavailable", tone: "bg-destructive" };
  if (listener === "connecting")
    return { label: "Checking Pi engine…", tone: "bg-muted-foreground" };
  if (session?.connected && session.ready)
    return { label: "Pi engine ready", tone: "bg-success" };
  if (operation === "start" || session?.connected)
    return {
      label: "Starting Pi engine…",
      tone: "bg-warning motion-safe:animate-pulse",
    };
  if (session)
    return { label: "Pi engine disconnected", tone: "bg-destructive" };
  return { label: "No Pi engine session", tone: "bg-muted-foreground" };
}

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
  const { label, tone } = engineStatus(state);
  return (
    <header className="@container flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
      {workspace && (
        <div className="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground @sm:flex">
          <span
            className="max-w-20 truncate font-medium @lg:max-w-36"
            title={workspace.stackRepos?.join("\n") ?? project}
          >
            {project}
          </span>
          <ChevronRight aria-hidden="true" className="size-3" />
          <span className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 font-mono text-[0.7rem]">
            <GitBranch aria-hidden="true" className="size-3" />
            <span
              className="max-w-20 truncate @lg:max-w-40"
              title={`${branch}\n${checkoutDetails}`}
            >
              {branch}
            </span>
          </span>
          {workspace.linked && (
            <span className="shrink-0 rounded border border-border px-1.5 py-0.5">
              worktree
            </span>
          )}
          <ChevronRight aria-hidden="true" className="size-3" />
        </div>
      )}
      <h1 className="min-w-0 truncate text-sm font-semibold" title={title}>
        {title}
      </h1>
      <p
        role="status"
        className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
      >
        <span aria-hidden="true" className={`size-1.5 rounded-full ${tone}`} />
        <span className="sr-only @lg:not-sr-only">{label}</span>
      </p>
      <WorkspaceActions
        key={workspace?.mainRoot}
        project={workspace?.mainRoot}
        cwd={workspace?.root}
        onRunTask={onRunTask}
      />
    </header>
  );
}
