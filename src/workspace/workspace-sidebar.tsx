import {
  Archive,
  ChevronDown,
  ChevronRight,
  Search,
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
import { displayPath, folderName } from "../display-path";
import type { CheckoutSessions } from "../engine/pi-events";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import type { SettingsTab } from "../settings/settings-dialog";
import type { WorktreeEdit, WorktreeRemoval } from "../worktree/pi-worktrees";
import { useWorktreeRemoval } from "../worktree/use-worktree-removal";
import { WorktreeRow } from "../worktree/worktree-row";
import { worktreeLabel } from "../worktree/worktree-settings";
import { CheckoutSessionList } from "./checkout-session-list";
import { useConversationNavigation } from "./history/use-conversation-navigation";
import { OtherWorkspaceSessions } from "./other-workspace-sessions";
import { SidebarWorkspaceSection } from "./sidebar-workspace-section";
import { useShiftHeld, useToday } from "./use-sidebar-clock";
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

const ConversationHistoryDialog = lazyDialog("Conversation history", () =>
  import("./history/conversation-history-dialog").then(
    ({ ConversationHistoryDialog }) => ConversationHistoryDialog,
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
  const removal = useWorktreeRemoval(pi);
  const session = state.session?.setup ? null : state.session;
  const mainPath = displayPath(workspace?.mainRoot ?? "");
  const canSwitch = canChangeSession(state);
  const today = useToday();
  const [showArchived, setShowArchived] = useState(false);
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  const history = useConversationNavigation(pi, navigationBlocked);
  const [toolsTab, setToolsTab] = useState<WorkspaceToolsTab | null>(null);
  const shiftHeld = useShiftHeld();
  useWorkspaceNavigation(
    pi,
    checkouts.filter(({ root }) => !state.removingWorktrees.includes(root)),
    navigationBlocked || history.mode !== null,
    showArchived,
    today,
    history.pins,
  );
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
      className="flex min-h-0 flex-1 flex-col bg-sidebar"
    >
      <div className="flex h-12 min-w-0 shrink-0 items-center gap-2 border-b border-border px-3">
        <img src={logo} alt="" className="size-7 shrink-0" />
        <p className="min-w-0 flex-1 truncate text-sm font-semibold tracking-[0.18em]">
          ARMETIQ
        </p>
      </div>

      <SidebarWorkspaceSection
        workspace={workspace}
        canSwitch={canSwitch}
        opening={Boolean(openingSession)}
        menuOpen={workspaceMenuOpen}
        toolsTab={toolsTab}
        onOpenWorkspace={onOpenWorkspace}
        onNewWorktree={() => setWorktreeModal("new")}
        onOpenTools={setToolsTab}
      />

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
          <HoverCard content="Find conversations (Ctrl+Shift+F)">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => history.setMode("search")}
              aria-label="Find conversations"
              aria-keyshortcuts="Control+Shift+F"
              aria-haspopup="dialog"
              className="ml-auto"
            >
              <Search aria-hidden="true" />
            </Button>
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
                ? "Open a conversation to read it, or use Restore to bring it back."
                : "No archived conversations in current worktrees."}{" "}
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0 text-xs"
                onClick={() => history.setMode("archived")}
              >
                Browse all archives
              </Button>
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

              const removing = state.removingWorktrees.includes(checkout.root);
              const current = checkout.root === workspace?.root;
              const canCollapse =
                !current &&
                checkout.sessions.some(
                  ({ archived }) => archived === showArchived,
                );
              const expanded = !canCollapse || !collapsed.has(checkout.root);

              // `contents` lets the active row stick across the whole list, not just its own item.
              return (
                <li
                  key={checkout.root}
                  aria-busy={removing}
                  className={
                    current
                      ? "contents"
                      : removing
                        ? "pointer-events-none opacity-60"
                        : undefined
                  }
                >
                  <div
                    className={`mt-3 flex min-w-0 items-center [li:first-child>&]:mt-0 ${current ? "sticky top-0 z-10 bg-sidebar" : ""}`}
                  >
                    {canCollapse && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={removing}
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "Collapse" : "Expand"} ${label}`}
                        onClick={() =>
                          setCollapsed((previous) => {
                            const next = new Set(previous);
                            if (next.has(checkout.root))
                              next.delete(checkout.root);
                            else next.add(checkout.root);
                            return next;
                          })
                        }
                      >
                        {expanded ? (
                          <ChevronDown aria-hidden="true" />
                        ) : (
                          <ChevronRight aria-hidden="true" />
                        )}
                      </Button>
                    )}
                    <div className="min-w-0 flex-1">
                      <WorktreeRow
                        checkout={checkout}
                        removing={removing}
                        path={path}
                        folder={folder}
                        label={label}
                        current={current}
                        main={main}
                        stack={Boolean(workspace?.stackName)}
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
                  </div>
                  {expanded && (
                    <div inert={removing} className="contents">
                      <CheckoutSessionList
                        key={String(showArchived)}
                        pi={pi}
                        checkout={checkout}
                        today={today}
                        archived={showArchived}
                        shiftHeld={shiftHeld}
                        history={history}
                        onRowRemoved={() =>
                          requestAnimationFrame(() =>
                            archiveToggle.current?.focus(),
                          )
                        }
                      />
                    </div>
                  )}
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
      {history.mode && (
        <DeferredDialog>
          <ConversationHistoryDialog
            key={history.mode}
            pi={pi}
            history={history}
            mode={history.mode}
            onClose={() => history.setMode(null)}
          />
        </DeferredDialog>
      )}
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
      {!worktreeModal && removal.confirmation}
      {worktreeModal && (
        <DeferredDialog>
          <WorktreeDialog
            pi={pi}
            onRemove={removal.remove}
            target={worktreeModal === "new" ? undefined : worktreeModal}
            onClose={() => setWorktreeModal(null)}
          />
        </DeferredDialog>
      )}
    </aside>
  );
}
