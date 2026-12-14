import {
  BookOpen,
  ChevronRight,
  FolderOpen,
  Layers,
  Plus,
  Server,
} from "lucide-react";
import { HoverCard } from "@/components/ui/hover-card";
import { Kbd } from "@/components/ui/kbd";
import type { WorkspaceToolsTab } from "../agent-tools/workspace-tools-dialog";
import { Button } from "../components/ui/button";
import { displayPath, folderName, remoteFolder } from "../display-path";
import type { Workspace } from "../engine/pi-events";
import { RemoteFolderIcon } from "./remote/remote-folder-icon";

export function SidebarWorkspaceSection({
  workspace,
  canSwitch,
  opening,
  menuOpen,
  toolsTab,
  onOpenWorkspace,
  onNewWorktree,
  onOpenTools,
}: {
  workspace: Workspace | null;
  canSwitch: boolean;
  opening: boolean;
  menuOpen: boolean;
  toolsTab: WorkspaceToolsTab | null;
  onOpenWorkspace: (anchor: HTMLElement) => void;
  onNewWorktree: () => void;
  onOpenTools: (tab: WorkspaceToolsTab) => void;
}) {
  const mainPath = displayPath(workspace?.mainRoot ?? "");
  const remote =
    workspace && !workspace.stackName ? remoteFolder(workspace.mainRoot) : null;
  return (
    <section aria-label="Workspace" className="shrink-0 p-2">
      <HoverCard
        content={
          workspace?.stackName
            ? `${workspace.stackName}\n${workspace.stackRepos?.map(displayPath).join("\n") ?? ""}\nChange workspace (Ctrl+O)`
            : workspace
              ? `${mainPath}\nChange folder (Ctrl+O)`
              : "Open folder (Ctrl+O)"
        }
      >
        <button
          id="workspace-button"
          type="button"
          disabled={!canSwitch}
          aria-haspopup="dialog"
          aria-keyshortcuts="Control+O"
          aria-expanded={menuOpen}
          onClick={(event) => onOpenWorkspace(event.currentTarget)}
          className={`group flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md border border-border bg-card px-2.5 py-2 text-left transition-colors hover:border-input hover:bg-accent disabled:cursor-default ${opening ? "" : "disabled:opacity-60"}`}
        >
          {workspace?.stackName ? (
            <Layers
              aria-hidden="true"
              className="size-4 shrink-0 text-primary"
            />
          ) : remote ? (
            <RemoteFolderIcon kind={remote.kind} />
          ) : (
            <FolderOpen
              aria-hidden="true"
              className="size-4 shrink-0 text-primary"
            />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">
              {workspace?.stackName ??
                (workspace
                  ? folderName(remote?.path ?? mainPath)
                  : "Open folder…")}
            </span>
            <span className="block truncate font-mono text-[0.7rem] text-muted-foreground">
              {workspace?.stackName
                ? `${workspace.stackRepos?.length ?? 0} repositories`
                : workspace
                  ? (remote?.path ?? mainPath)
                  : "No folder open"}
            </span>
            {remote && (
              <span className="block truncate text-[0.625rem] leading-tight text-muted-foreground/80">
                <span className="sr-only">Remote folder, </span>
                {remote.kind === "ssh" ? "SSH" : "WSL"} · {remote.connection}
              </span>
            )}
          </span>
          <Kbd className="hidden sm:group-hover:inline">Ctrl+O</Kbd>
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        </button>
      </HoverCard>
      <div className="mt-1 flex min-w-0 items-center gap-0.5">
        <HoverCard content={workspace ? undefined : "Open a folder first"}>
          <span className="flex min-w-0 flex-1">
            <Button
              variant="ghost"
              size="sm"
              id="new-worktree-button"
              aria-label={
                workspace?.stackName ? "New worktree group" : undefined
              }
              aria-haspopup="dialog"
              disabled={!workspace || !canSwitch}
              onClick={onNewWorktree}
              className="min-w-0 flex-1 justify-start px-2.5"
            >
              <Plus aria-hidden="true" />
              <span className="truncate">
                {workspace?.stackName ? "New group" : "New worktree"}
              </span>
            </Button>
          </span>
        </HoverCard>
        {workspace &&
          (
            [
              ["skills", "Skills", BookOpen],
              ["mcp", "MCP", Server],
            ] as const
          ).map(([id, text, Icon]) => (
            <HoverCard key={id} content={`${text} for this workspace`}>
              <Button
                variant="ghost"
                size="sm"
                aria-haspopup="dialog"
                aria-expanded={toolsTab === id}
                aria-label={`${text} for this workspace`}
                onClick={() => onOpenTools(id)}
                className="gap-1.5 px-2"
              >
                <Icon aria-hidden="true" />
              </Button>
            </HoverCard>
          ))}
      </div>
      {workspace?.initialized && (
        <p className="mt-1.5 px-1 text-xs text-muted-foreground">
          Git repository initialized.
        </p>
      )}
    </section>
  );
}
