import { FolderOpen } from "lucide-react";
import { useToast } from "../components/ui/toast";
import { displayPath, folderName } from "../display-path";
import type { Workspace } from "../engine/pi-events";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { SessionRow } from "./session-row";

function workspaceLabel(workspace: Workspace): string {
  const name =
    workspace.stackName ?? folderName(displayPath(workspace.mainRoot));
  return workspace.linked
    ? `${name} · ${workspace.branch ?? folderName(displayPath(workspace.root))}`
    : name;
}

/** Sessions in other workspaces that are working, unread or need an answer. */
export function OtherWorkspaceSessions({
  pi,
  today,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  today: Date;
}) {
  const toast = useToast();
  const groups = pi.otherWorkspaceSessions();
  if (!groups.length) return null;
  const canSwitch = canChangeSession(pi.state);

  async function open(workspace: Workspace, id: string, processId: string) {
    const failure = await pi.openWorkspaceSession(workspace, id, processId);
    if (failure)
      toast.show({ id: `open-session:${id}`, tone: "error", message: failure });
  }

  return (
    <section
      aria-labelledby="other-workspaces-heading"
      className="max-h-[40%] shrink-0 overflow-auto border-b border-border px-2 pb-2"
    >
      <h2
        id="other-workspaces-heading"
        className="flex min-h-8 items-center pl-2 text-[0.7rem] font-semibold tracking-wider text-muted-foreground uppercase"
      >
        Other workspaces
      </h2>
      <ul className="space-y-2">
        {groups.map(({ workspace, sessions }) => {
          const label = workspaceLabel(workspace);
          return (
            <li key={workspace.root}>
              <p
                title={displayPath(workspace.root)}
                className="flex min-w-0 items-center gap-1.5 px-2 text-xs font-medium"
              >
                <FolderOpen
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-primary"
                />
                <span className="truncate">{label}</span>
              </p>
              <ul className="mt-1 ml-[0.9rem] space-y-0.5 border-l border-border pl-1.5">
                {sessions.map(({ id, processId, title, view }) => (
                  <li key={processId}>
                    <SessionRow
                      active={false}
                      label={title}
                      timestamp={view.lastMessageAt}
                      today={today}
                      waiting={view.dialogs.length > 0}
                      busy={Boolean(view.run)}
                      unread={view.unread}
                      disabled={!canSwitch}
                      transcript={{ checkout: workspace.root, id }}
                      onClick={() => void open(workspace, id, processId)}
                    />
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
