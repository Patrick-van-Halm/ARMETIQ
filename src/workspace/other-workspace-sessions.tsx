import { ChevronRight, Folder, Layers, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { HoverCard } from "@/components/ui/hover-card";
import { InlineError } from "@/components/ui/inline-error";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { useToast } from "../components/ui/toast";
import { displayPath, folderName, remoteFolder } from "../display-path";
import { canCloseOneOff } from "../engine/other-workspace-sessions";
import type { Workspace } from "../engine/pi-events";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import {
  getConfirmOneOffClose,
  setConfirmOneOffClose,
} from "../settings/desktop-preferences";
import { worktreeLabel } from "../worktree/worktree-settings";
import { RemoteFolderIcon } from "./remote/remote-folder-icon";
import { SessionRow } from "./session-row";

function WorkspaceIcon({ workspace }: { workspace: Workspace }) {
  if (workspace.stackName)
    return (
      <Layers aria-hidden="true" className="size-4 shrink-0 text-primary" />
    );
  const remote = remoteFolder(workspace.mainRoot);
  if (remote) return <RemoteFolderIcon kind={remote.kind} />;
  return <Folder aria-hidden="true" className="size-4 shrink-0 text-primary" />;
}

/** One-off sessions and sessions that need attention in other workspaces. */
export function OtherWorkspaceSessions({
  pi,
  today,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  today: Date;
}) {
  const toast = useToast();
  const [collapsed, setCollapsed] = useState(false);
  const [closing, setClosing] = useState<{
    processId: string;
    title: string;
  }>();
  const [closeError, setCloseError] = useState<string>();
  const [alwaysConfirm, setAlwaysConfirm] = useState(true);
  const isClosing = Boolean(
    closing && pi.state.operation === "session-history",
  );

  async function close(processId: string, confirmPreference?: boolean) {
    setCloseError(undefined);
    const failure = await pi.closeOneOff(processId);
    if (failure) {
      if (confirmPreference !== undefined) setCloseError(failure);
      else
        toast.show({
          id: `close-one-off:${processId}`,
          tone: "error",
          message: failure,
        });
      return;
    }
    if (confirmPreference !== undefined)
      setConfirmOneOffClose(confirmPreference);
    setClosing(undefined);
  }
  const { groups, oneOffs } = pi.otherWorkspaceSessions();
  if (!groups.length && !oneOffs.length) return null;
  const canSwitch = canChangeSession(pi.state);

  async function open(workspace: Workspace, id: string, processId: string) {
    const failure = await pi.openWorkspaceSession(workspace, id, processId);
    if (failure)
      toast.show({ id: `open-session:${id}`, tone: "error", message: failure });
  }

  async function openProject(workspace: Workspace) {
    const failure = await pi.openWorkspace(
      workspace.stackName
        ? { stackId: folderName(workspace.mainRoot) }
        : { folder: workspace.mainRoot },
    );
    if (failure)
      toast.show({
        id: `open-workspace:${workspace.mainRoot}`,
        tone: "error",
        message: failure,
      });
  }

  return (
    <section
      aria-labelledby="other-workspaces-heading"
      className="max-h-[40%] shrink-0 overflow-auto border-t border-border px-2"
    >
      <h2 id="other-workspaces-heading">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls="other-workspaces-list"
          onClick={() => setCollapsed((value) => !value)}
          className="flex min-h-8 w-full cursor-pointer items-center gap-1 rounded-md pl-2 text-[0.7rem] font-semibold tracking-wider text-muted-foreground uppercase hover:text-foreground focus-visible:-outline-offset-2"
        >
          <ChevronRight
            aria-hidden="true"
            className={`size-3.5 shrink-0 transition-transform ${collapsed ? "" : "rotate-90"}`}
          />
          Other sessions
        </button>
      </h2>
      <ul
        id="other-workspaces-list"
        hidden={collapsed}
        className="space-y-2 pb-2"
      >
        {oneOffs.map(({ id, processId, title, view }) => {
          const active = processId === pi.state.session?.processId;
          return (
            <li key={processId} className="flex items-center gap-1">
              <SessionRow
                active={active}
                label={title}
                timestamp={view.lastMessageAt}
                today={today}
                dialog={view.dialogs[0]}
                busy={Boolean(view.run)}
                unread={view.unread}
                disabled={!canSwitch}
                onClick={() => {
                  if (!active)
                    void pi.startSession(id, undefined, { oneOff: true });
                }}
              />
              {canCloseOneOff(view) && (
                <HoverCard
                  content="Close one-off session (Shift-click to skip confirmation)"
                  side="left"
                >
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="size-6 text-muted-foreground [&_svg]:size-3.5"
                    aria-label={`Close ${title}`}
                    disabled={!canSwitch}
                    onClick={(event) => {
                      if (event.shiftKey || !getConfirmOneOffClose()) {
                        void close(processId);
                        return;
                      }
                      setCloseError(undefined);
                      setAlwaysConfirm(true);
                      setClosing({ processId, title });
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </HoverCard>
              )}
            </li>
          );
        })}
        {groups.map(({ workspace, sessions }) => {
          const path = displayPath(workspace.mainRoot);
          return (
            <li key={workspace.mainRoot}>
              <HoverCard content={`Open ${path}`}>
                <button
                  type="button"
                  disabled={!canSwitch}
                  onClick={() => void openProject(workspace)}
                  className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md pr-2 pl-1.75 text-left text-sm font-medium transition-colors hover:bg-accent/60 focus-visible:-outline-offset-2 disabled:cursor-default disabled:opacity-60"
                >
                  <WorkspaceIcon workspace={workspace} />
                  <span className="truncate">
                    {workspace.stackName ?? folderName(path)}
                  </span>
                </button>
              </HoverCard>
              <ul className="mt-0.5 ml-[0.9rem] space-y-0.5 border-l border-border pl-1.5">
                {sessions.map(
                  ({ id, processId, title, view, workspace: checkout }) => (
                    <li key={processId}>
                      <SessionRow
                        active={false}
                        worktree={
                          checkout.root === checkout.mainRoot
                            ? "main"
                            : worktreeLabel(
                                checkout.root,
                                folderName(displayPath(checkout.root)),
                              )
                        }
                        label={title}
                        timestamp={view.lastMessageAt}
                        today={today}
                        dialog={view.dialogs[0]}
                        busy={Boolean(view.run)}
                        unread={view.unread}
                        disabled={!canSwitch}
                        transcript={{ checkout: checkout.root, id }}
                        onClick={() => void open(checkout, id, processId)}
                      />
                    </li>
                  ),
                )}
              </ul>
            </li>
          );
        })}
      </ul>
      {closing && (
        <Modal
          open
          title="Close one-off session?"
          initialFocus="[data-cancel]"
          closeDisabled={isClosing}
          onClose={() => setClosing(undefined)}
          className="w-[min(29rem,calc(100%-2rem))]"
        >
          <div className="space-y-4 p-4">
            <p className="text-sm wrap-anywhere text-muted-foreground">
              Closing{" "}
              <strong className="text-foreground">{closing.title}</strong>{" "}
              discards the conversation. One-off sessions aren’t archived.
            </p>
            {closeError && <InlineError message={closeError} />}
            <div className="flex items-center gap-2">
              <Checkbox
                id="always-confirm-one-off-close"
                checked={alwaysConfirm}
                disabled={isClosing}
                onCheckedChange={(checked) =>
                  setAlwaysConfirm(checked === true)
                }
              />
              <Label htmlFor="always-confirm-one-off-close">
                Always confirm
              </Label>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                data-cancel=""
                variant="ghost"
                disabled={isClosing}
                onClick={() => setClosing(undefined)}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={!canSwitch}
                onClick={() => void close(closing.processId, alwaysConfirm)}
              >
                {isClosing ? "Closing…" : "Close session"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
