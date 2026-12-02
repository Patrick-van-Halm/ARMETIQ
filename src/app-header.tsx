import { GitBranch, Globe2, Waypoints } from "lucide-react";
import { Button } from "./components/ui/button";
import type { Model } from "./engine/pi-workspace-state";
import { displayPath } from "./workspace/workspace-sidebar";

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
  browserOpen,
  onToggleBrowser,
  apiMapOpen,
  onToggleApiMap,
}: {
  title: string;
  state: Model;
  browserOpen: boolean;
  onToggleBrowser: () => void;
  apiMapOpen: boolean;
  onToggleApiMap: () => void;
}) {
  const { workspace } = state;
  const checkoutPath = displayPath(workspace?.root ?? "");
  const selectedPath = displayPath(workspace?.selectedPath ?? "");
  const { label, tone } = engineStatus(state);
  return (
    <header className="@container flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
      <h1
        className="min-w-0 shrink truncate text-sm font-semibold"
        title={title}
      >
        {title}
      </h1>
      {workspace && (
        <div className="hidden min-w-0 flex-1 items-center gap-1.5 overflow-hidden font-mono text-[0.7rem] text-muted-foreground @lg:flex">
          <span className="flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5">
            <GitBranch aria-hidden="true" className="size-3" />
            <span
              className="max-w-40 truncate"
              title={workspace.branch ?? "No branch reported"}
            >
              {workspace.branch ??
                (workspace.stackName ? "Stack" : "no branch")}
            </span>
          </span>
          {workspace.linked && (
            <span className="shrink-0 rounded border border-border px-1.5 py-0.5">
              worktree
            </span>
          )}
          <span
            className="min-w-0 truncate"
            title={
              workspace.stackRepos?.join("\n") ??
              (selectedPath === checkoutPath
                ? checkoutPath
                : `${checkoutPath}\nSelected folder: ${selectedPath}`)
            }
          >
            {workspace.stackName ?? `local:${checkoutPath}`}
          </span>
        </div>
      )}
      <p
        role="status"
        className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
      >
        <span aria-hidden="true" className={`size-1.5 rounded-full ${tone}`} />
        <span className="sr-only @lg:not-sr-only">{label}</span>
      </p>
      {workspace && (
        <Button
          size="sm"
          variant={apiMapOpen ? "secondary" : "ghost"}
          aria-pressed={apiMapOpen}
          aria-keyshortcuts="Control+G"
          title="Toggle API map: routes, calls and commands, and how repositories connect (Ctrl+G)"
          onClick={onToggleApiMap}
        >
          <Waypoints aria-hidden="true" /> API map
        </Button>
      )}
      <Button
        size="sm"
        variant={browserOpen ? "secondary" : "ghost"}
        aria-pressed={browserOpen}
        aria-keyshortcuts="Control+B"
        title="Toggle Browser (Ctrl+B)"
        onClick={onToggleBrowser}
      >
        <Globe2 aria-hidden="true" /> Browser
      </Button>
    </header>
  );
}
