import {
  Archive,
  BookOpen,
  ChevronRight,
  FolderOpen,
  Layers,
  Plus,
  Server,
  Settings,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { Kbd } from "@/components/ui/kbd";
import type { WorkspaceToolsTab } from "../agent-tools/workspace-tools-dialog";
import logo from "../assets/logo.png";
import { Button } from "../components/ui/button";
import { DeferredDialog, lazyDialog } from "../components/ui/deferred-dialog";
import { InlineError } from "../components/ui/inline-error";
import { useToast } from "../components/ui/toast";
import { displayPath, folderName, remoteFolder } from "../display-path";
import type { CheckoutSessions } from "../engine/pi-events";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import type { SettingsTab } from "../settings/settings-dialog";
import type { WorktreeEdit, WorktreeRemoval } from "../worktree/pi-worktrees";
import { WorktreeRow } from "../worktree/worktree-row";
import { worktreeLabel } from "../worktree/worktree-settings";
import { CheckoutSessionList } from "./checkout-session-list";
import { OtherWorkspaceSessions } from "./other-workspace-sessions";
import { RemoteFolderIcon } from "./remote/remote-folder-icon";
import { useWorkspaceNavigation } from "./use-workspace-navigation";

const WorkspaceToolsDialog = lazyDialog("Workspace tools", () =>
  import("../agent-tools/workspace-tools-dialog").then(
    ({ WorkspaceToolsDialog }) => WorkspaceToolsDialog,
  ),
);
const WorktreeDialog = lazyDialog("Worktree", () =>
  import("../worktree/worktree-dialog").then(
    ({ WorktreeDialog }) => WorktreeDialog,
  ),
);

export { displayPath, folderName };

export function WorkspaceSidebar({
  pi,
  checkouts,
  settingsOpen,
  onOpenSettings,
  onOpenWorkspace,
  workspaceMenuOpen,
  navigationBlocked,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  checkouts: CheckoutSessions[];
  settingsOpen: boolean;
  onOpenSettings: (tab?: SettingsTab) => void;
  onOpenWorkspace: (anchor: HTMLElement) => void;
  workspaceMenuOpen: boolean;
  navigationBlocked: boolean;
}) {
  const { state } = pi;
  const toast = useToast();
  const { workspace, operation, modelSettings } = state;
  const [worktreeModal, setWorktreeModal] = useState<
    WorktreeEdit | WorktreeRemoval | "new" | null
  >(null);
  const session = state.session?.setup ? null : state.session;
  const mainPath = displayPath(workspace?.mainRoot ?? "");
  const remote =
    workspace && !workspace.stackName ? remoteFolder(workspace.mainRoot) : null;
  const canSwitch = canChangeSession(state);
  const [today, setToday] = useState(() => new Date());
  const [showArchived, setShowArchived] = useState(false);
  const [toolsTab, setToolsTab] = useState<WorkspaceToolsTab | null>(null);
  const [shiftHeld, setShiftHeld] = useState(false);
  useEffect(() => {
    // Ignore Shift while typing so capitalization never toggles delete icons.
    const syncShift = (event: KeyboardEvent) =>
      setShiftHeld(
        event.shiftKey &&
          !(
            event.target instanceof HTMLElement &&
            event.target.closest("input, textarea, [contenteditable]")
          ),
      );
    const resetShift = () => setShiftHeld(false);
    window.addEventListener("keydown", syncShift, true);
    window.addEventListener("keyup", syncShift, true);
    window.addEventListener("blur", resetShift);
    return () => {
      window.removeEventListener("keydown", syncShift, true);
      window.removeEventListener("keyup", syncShift, true);
      window.removeEventListener("blur", resetShift);
    };
  }, []);
  useWorkspaceNavigation(pi, checkouts, navigationBlocked, showArchived);
  const archiveToggle = useRef<HTMLButtonElement>(null);
  const archivedCount = checkouts.reduce(
    (count, { sessions }) =>
      count + sessions.filter(({ archived }) => archived).length,
    0,
  );
  // When typing unarchives the open chat, return to the session list where it now lives.
  const openArchived = checkouts
    .find(({ root }) => root === workspace?.root)
    ?.sessions.find(({ id }) => id === session?.id)?.archived;
  const openSession = useRef({ id: session?.id, archived: openArchived });
  useEffect(() => {
    const previous = openSession.current;
    if (
      previous.id === session?.id &&
      previous.archived &&
      openArchived === false
    )
      setShowArchived(false);
    openSession.current = { id: session?.id, archived: openArchived };
  }, [session?.id, openArchived]);
  useEffect(() => {
    const midnight = new Date(today);
    midnight.setHours(24, 0, 0, 0);
    const timer = window.setTimeout(
      () => setToday(new Date()),
      Math.max(0, midnight.getTime() - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [today]);
  async function archiveAll(root: string, label: string, ids: string[]) {
    const error = await pi.archiveWorktreeSessions(root, ids);
    toast.show({
      id: `archive-worktree:${root}`,
      tone: error ? "error" : "success",
      message: error ?? `Archived all sessions in “${label}”.`,
    });
  }

  const openingSession =
    session &&
    (operation === "start" || (operation === "settings" && !modelSettings));
  return (
    <aside
      aria-label="Workspace and sessions"
      className="flex min-h-0 flex-col border-r border-border bg-sidebar"
    >
      <div className="flex h-12 min-w-0 shrink-0 items-center gap-2 border-b border-border px-3">
        <img src={logo} alt="" className="size-7 shrink-0" />
        <p className="min-w-0 flex-1 truncate text-sm font-semibold tracking-[0.18em]">
          ARMETIQ
        </p>
      </div>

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
            aria-expanded={workspaceMenuOpen}
            onClick={(event) => onOpenWorkspace(event.currentTarget)}
            className={`group flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md border border-border bg-card px-2.5 py-2 text-left transition-colors hover:border-input hover:bg-accent disabled:cursor-default ${openingSession ? "" : "disabled:opacity-60"}`}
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
                aria-haspopup="dialog"
                disabled={!workspace || !canSwitch}
                onClick={() => setWorktreeModal("new")}
                className="min-w-0 flex-1 justify-start px-2.5"
              >
                <Plus aria-hidden="true" />
                <span className="truncate">New worktree</span>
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
                  onClick={() => setToolsTab(id)}
                  className="gap-1.5 px-2"
                >
                  <Icon aria-hidden="true" />
                  <span className="hidden lg:inline">{text}</span>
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

      <nav
        aria-labelledby="sessions-heading"
        aria-keyshortcuts="Control+ArrowUp Control+ArrowDown Control+Tab"
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex min-h-8 items-center justify-between gap-1 px-2">
          <HoverCard content="Previous or next session: Ctrl+↑/↓">
            <h2
              id="sessions-heading"
              className="pl-2 text-[0.7rem] font-semibold tracking-wider text-muted-foreground uppercase"
            >
              Sessions
            </h2>
          </HoverCard>
          {workspace && (
            <Button
              ref={archiveToggle}
              variant="ghost"
              size="sm"
              aria-pressed={showArchived}
              aria-label={`Show archived sessions (${archivedCount})`}
              onClick={() => setShowArchived((value) => !value)}
              className="aria-pressed:bg-accent aria-pressed:text-foreground"
            >
              <Archive aria-hidden="true" />
              {showArchived ? "Done" : "Archived"}
              {!showArchived && archivedCount > 0 && (
                <span className="text-muted-foreground tabular-nums">
                  {archivedCount}
                </span>
              )}
            </Button>
          )}
        </div>
        <div className="min-h-0 overflow-auto px-2 pb-2">
          {state.listing && (
            <p
              role="status"
              className="px-2 py-2 text-xs text-muted-foreground"
            >
              Loading sessions…
            </p>
          )}
          {state.listError && (
            <InlineError
              compact
              className="mb-2"
              message={state.listError}
              action={{
                label: "Retry",
                disabled: !canSwitch,
                onClick: () => void pi.refreshSessions(),
              }}
            />
          )}
          {!workspace && (
            <p className="px-2 py-2 text-xs leading-5 text-muted-foreground">
              Open a folder to see its sessions.
            </p>
          )}
          {workspace && showArchived && !state.listing && !state.listError && (
            <p
              role="status"
              className="px-2 pb-2 text-xs leading-5 text-muted-foreground"
            >
              {archivedCount
                ? "Select a session to restore it. Shift+Delete deletes it permanently."
                : "No archived sessions. Archive one with Delete or the archive button."}
            </p>
          )}
          <ul>
            {checkouts.map((checkout) => {
              if (
                showArchived &&
                !checkout.sessions.some(({ archived }) => archived)
              )
                return null;
              const path = displayPath(checkout.root);
              const main = checkout.root === workspace?.mainRoot;
              const folder = folderName(path);
              const label = main
                ? "Main"
                : worktreeLabel(checkout.root, folder);
              const unarchivedIds = checkout.sessions.flatMap((item) =>
                item.archived ? [] : [item.id],
              );

              const current = checkout.root === workspace?.root;

              // `contents` lets the active row stick across the whole list, not just its own item.
              return (
                <li
                  key={checkout.root}
                  className={current ? "contents" : undefined}
                >
                  <div
                    className={`mt-3 [li:first-child>&]:mt-0 ${current ? "sticky top-0 z-10 bg-sidebar" : ""}`}
                  >
                    <WorktreeRow
                      checkout={checkout}
                      path={path}
                      folder={folder}
                      label={label}
                      current={current}
                      main={main}
                      editable={!workspace?.stackName}
                      canSwitch={canSwitch}
                      onNewSession={() => void pi.newSession(checkout.root)}
                      canArchiveAll={
                        canSwitch &&
                        !state.listing &&
                        !state.listError &&
                        unarchivedIds.length > 0
                      }
                      onArchiveAll={() =>
                        void archiveAll(checkout.root, label, unarchivedIds)
                      }
                      onEdit={setWorktreeModal}
                      onRemove={setWorktreeModal}
                    />
                  </div>
                  <CheckoutSessionList
                    key={String(showArchived)}
                    pi={pi}
                    checkout={checkout}
                    today={today}
                    archived={showArchived}
                    shiftHeld={shiftHeld}
                    onRowRemoved={() =>
                      requestAnimationFrame(() =>
                        archiveToggle.current?.focus(),
                      )
                    }
                  />
                </li>
              );
            })}
          </ul>
        </div>
      </nav>

      <OtherWorkspaceSessions pi={pi} today={today} />

      <div className="shrink-0 border-t border-border p-2">
        <button
          type="button"
          aria-haspopup="dialog"
          aria-controls="settings-dialog"
          aria-expanded={settingsOpen}
          aria-keyshortcuts="Control+,"
          onClick={() => onOpenSettings()}
          className={`flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:-outline-offset-2 ${settingsOpen ? "bg-accent text-foreground" : "text-muted-foreground"}`}
        >
          <Settings aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Settings</span>
          <Kbd className="shrink-0">Ctrl+,</Kbd>
        </button>
      </div>
      {toolsTab && workspace && (
        <DeferredDialog>
          <WorkspaceToolsDialog
            tab={toolsTab}
            workspaceName={workspace.stackName ?? folderName(mainPath)}
            stack={Boolean(workspace.stackName)}
            onTabChange={setToolsTab}
            onClose={() => setToolsTab(null)}
            onOpenSettings={(tab) => {
              setToolsTab(null);
              onOpenSettings(tab);
            }}
          />
        </DeferredDialog>
      )}
      {worktreeModal && (
        <DeferredDialog>
          <WorktreeDialog
            pi={pi}
            target={worktreeModal === "new" ? undefined : worktreeModal}
            onClose={() => setWorktreeModal(null)}
          />
        </DeferredDialog>
      )}
    </aside>
  );
}
