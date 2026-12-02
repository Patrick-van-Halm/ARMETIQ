import { ChevronRight, FolderOpen, Plug, Plus } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Kbd } from "@/components/ui/kbd";
import { AppHeader } from "./app-header";
import {
  BrowserPermission,
  readBrowserRequest,
} from "./browser/browser-permission";
import { Button } from "./components/ui/button";
import { DeferredDialog, lazyDialog } from "./components/ui/deferred-dialog";
import { ConversationComposer } from "./conversation/conversation-composer";
import { ConversationError } from "./conversation/conversation-error";
import { ConversationTranscript } from "./conversation/conversation-transcript";
import { PiDialogPrompt } from "./conversation/pi-dialog";
import { streamText } from "./engine/pi-events";
import {
  activeSessionInfo,
  canChangeSession,
} from "./engine/pi-workspace-state";
import { usePiWorkspace } from "./engine/use-pi-workspace";
import { AgentInstallOverlay } from "./settings/agent-install-overlay";
import {
  ProviderSetup,
  TourProgress,
  useOnboarding,
} from "./settings/onboarding";
import { ProviderSignIn } from "./settings/provider-sign-in";
import type { SettingsTab } from "./settings/settings-dialog";
import { useAppHotkeys } from "./use-app-hotkeys";
import { useErrorToasts } from "./use-error-toasts";
import { rememberFolder } from "./workspace/recent-folders";
import { useFolderMenu } from "./workspace/use-folder-menu";
import { WorkspaceMenu } from "./workspace/workspace-menu";
import { stackRowPrefix } from "./workspace/workspace-menu-list";
import { folderName, WorkspaceSidebar } from "./workspace/workspace-sidebar";

const BrowserPane = lazy(() =>
  import("./browser/browser-pane").then(({ BrowserPane }) => ({
    default: BrowserPane,
  })),
);
const ApiMapPane = lazy(() =>
  import("./workspace/api-map/api-map-pane").then(({ ApiMapPane }) => ({
    default: ApiMapPane,
  })),
);
const SettingsDialog = lazyDialog("Settings", () =>
  import("./settings/settings-dialog").then(
    ({ SettingsDialog }) => SettingsDialog,
  ),
);
const WorkspaceDialog = lazyDialog("Open remote folder", () =>
  import("./workspace/workspace-dialog").then(
    ({ WorkspaceDialog }) => WorkspaceDialog,
  ),
);
const StackSetup = lazyDialog("New stack", () =>
  import("./workspace/stack/stack-setup").then(({ StackSetup }) => StackSetup),
);

function Shortcut({ keys }: { keys: string }) {
  return (
    <Kbd className="ml-1 border-primary-foreground/20 bg-primary-foreground/10 text-current/70">
      {keys}
    </Kbd>
  );
}

export function App() {
  const [browserOpen, setBrowserOpen] = useState(false);
  const toggleBrowser = useCallback(() => setBrowserOpen((open) => !open), []);
  const showBrowser = useCallback(() => setBrowserOpen(true), []);
  const [apiMapOpen, setApiMapOpen] = useState(false);
  const toggleApiMap = useCallback(() => setApiMapOpen((open) => !open), []);
  const [settingsVisibility, setSettingsVisibility] = useState<
    "unopened" | "open" | "closed"
  >("unopened");
  const settingsOpen = settingsVisibility === "open";
  const [settingsTab, setSettingsTab] = useState<SettingsTab>();
  const openSettings = useCallback((tab?: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsVisibility("open");
  }, []);
  const [stackSetupOpen, setStackSetupOpen] = useState(false);
  const [workspaceDialog, setWorkspaceDialog] = useState({
    open: false,
    id: 0,
  });
  const showWorkspaceDialog = useCallback(() => {
    setWorkspaceDialog(({ id }) => ({ open: true, id: id + 1 }));
  }, []);
  const {
    anchor: folderMenu,
    shown: shownFolderMenu,
    toggle: toggleFolderMenu,
    toggleFromShortcut,
    close: closeFolderMenu,
    exited: folderMenuExited,
  } = useFolderMenu();
  const pi = usePiWorkspace(!settingsOpen);
  const { state } = pi;
  const openedFolder = state.workspace?.stackName
    ? undefined
    : state.workspace?.mainRoot;
  useEffect(() => {
    if (openedFolder) rememberFolder(openedFolder);
  }, [openedFolder]);
  const closeSettings = useCallback(() => {
    setSettingsVisibility((visibility) =>
      visibility === "open" ? "closed" : visibility,
    );
  }, []);
  const { needsSetup, showSetupProgress, tourStep, finishTour } =
    useOnboarding(pi);
  useErrorToasts(pi, { setupScreen: needsSetup, settingsOpen });
  const { workspace, dialogs, modelSettings, providerAuth } = state;
  const session = state.session?.setup ? null : state.session;
  const canSwitch = canChangeSession(state);
  const isRunning = state.run !== null;
  const activeDialog = dialogs[0];
  const { checkouts, title } = activeSessionInfo(state, session);
  const liveText = streamText(state.blocks);
  const emptyConversation = !state.items.length && !liveText && !isRunning;
  const needsProvider = Boolean(modelSettings && !modelSettings.models.length);

  // Agent questions render inline above the composer instead of as a modal.
  const blockingDialog =
    activeDialog?.method === "ask" ? undefined : activeDialog;
  const modalOpen = Boolean(blockingDialog || providerAuth);
  const browserRequest = readBrowserRequest(blockingDialog);
  const sessionPrompt =
    !providerAuth &&
    blockingDialog &&
    (browserRequest ? (
      <BrowserPermission
        key={blockingDialog.id}
        request={browserRequest}
        dialog={blockingDialog}
        onAnswer={pi.answerDialog}
        onShow={showBrowser}
      />
    ) : (
      <PiDialogPrompt
        key={blockingDialog.id}
        request={blockingDialog}
        onAnswer={pi.answerDialog}
        onExpire={pi.dismissDialog}
      />
    ));
  useAppHotkeys({
    blocked: needsSetup || modalOpen,
    canSwitch,
    hasWorkspace: Boolean(workspace),
    toggleBrowser,
    toggleApiMap,
    toggleSettings: () => {
      closeFolderMenu();
      setSettingsVisibility((visibility) =>
        visibility === "open" ? "closed" : "open",
      );
    },
    toggleFolderMenu: () => {
      closeSettings();
      toggleFromShortcut();
    },
    newSession: () => {
      closeFolderMenu();
      closeSettings();
      void pi.newSession();
    },
  });

  if (needsSetup)
    return (
      <>
        <ProviderSetup pi={pi} showProgress={showSetupProgress} />
        {sessionPrompt}
      </>
    );

  const workspaceButton = (
    <Button
      disabled={!canSwitch}
      aria-haspopup="dialog"
      aria-expanded={Boolean(
        folderMenu && folderMenu.id !== "workspace-button",
      )}
      onClick={(event) => toggleFolderMenu(event.currentTarget)}
    >
      <FolderOpen aria-hidden="true" /> Open folder <Shortcut keys="Ctrl+O" />
      <ChevronRight aria-hidden="true" />
    </Button>
  );
  const newButton = (
    <Button
      aria-keyshortcuts="Control+N"
      disabled={!canSwitch}
      onClick={() => void pi.newSession()}
    >
      <Plus aria-hidden="true" /> New session <Shortcut keys="Ctrl+N" />
    </Button>
  );
  const connectButton = (
    <Button onClick={() => openSettings("providers")}>
      <Plug aria-hidden="true" /> Connect provider
    </Button>
  );

  return (
    <div className="grid h-full grid-cols-[minmax(10rem,32%)_minmax(0,1fr)] overflow-clip sm:grid-cols-[15rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)]">
      <WorkspaceSidebar
        pi={pi}
        checkouts={checkouts}
        settingsOpen={settingsOpen}
        onOpenSettings={openSettings}
        onOpenWorkspace={toggleFolderMenu}
        workspaceMenuOpen={folderMenu?.id === "workspace-button"}
        navigationBlocked={Boolean(folderMenu || settingsOpen || modalOpen)}
      />
      <main className="flex min-h-0 min-w-0 flex-col">
        <AppHeader
          title={title}
          state={state}
          browserOpen={browserOpen}
          onToggleBrowser={toggleBrowser}
          apiMapOpen={apiMapOpen}
          onToggleApiMap={toggleApiMap}
        />
        <div className="flex min-h-0 flex-1">
          <div
            className={`flex min-h-0 min-w-0 flex-1 flex-col ${apiMapOpen && workspace ? "max-lg:hidden" : ""}`}
          >
            {browserOpen && (
              <Suspense
                fallback={
                  <p
                    role="status"
                    className="p-4 text-sm text-muted-foreground"
                  >
                    Opening browser…
                  </p>
                }
              >
                <BrowserPane
                  blocked={Boolean(
                    settingsOpen ||
                      modalOpen ||
                      shownFolderMenu ||
                      workspaceDialog.open ||
                      stackSetupOpen,
                  )}
                />
              </Suspense>
            )}
            <div
              className={
                browserOpen ? "hidden" : "flex min-h-0 flex-1 flex-col"
              }
            >
              <ConversationTranscript
                state={state}
                liveText={liveText}
                emptyConversation={emptyConversation}
                needsProvider={needsProvider}
                workspaceButton={workspaceButton}
                newButton={newButton}
                connectButton={connectButton}
                tour={
                  tourStep && (
                    <TourProgress step={tourStep} onSkip={finishTour} />
                  )
                }
              />
              <ConversationError
                pi={pi}
                session={session}
                canSwitch={canSwitch}
              />
              {session && (
                <ConversationComposer
                  pi={pi}
                  needsProvider={needsProvider}
                  emptyConversation={emptyConversation}
                  connectButton={connectButton}
                />
              )}
            </div>
          </div>
          {apiMapOpen && workspace && (
            <Suspense
              fallback={
                <p role="status" className="p-4 text-sm text-muted-foreground">
                  Opening API map…
                </p>
              }
            >
              <ApiMapPane
                key={workspace.root}
                stack={Boolean(workspace.stackName)}
                onClose={() => setApiMapOpen(false)}
              />
            </Suspense>
          )}
        </div>
      </main>
      {settingsVisibility !== "unopened" && (
        <DeferredDialog showLoading={settingsOpen}>
          <SettingsDialog
            pi={pi}
            open={settingsOpen}
            initialTab={settingsTab}
            onClose={closeSettings}
          />
        </DeferredDialog>
      )}
      {workspaceDialog.id > 0 && (
        <DeferredDialog showLoading={workspaceDialog.open}>
          <WorkspaceDialog
            key={workspaceDialog.id}
            open={workspaceDialog.open}
            onClose={() =>
              setWorkspaceDialog(({ id }) => ({ open: false, id }))
            }
          />
        </DeferredDialog>
      )}
      {shownFolderMenu && (
        <WorkspaceMenu
          anchor={shownFolderMenu}
          currentPath={
            workspace?.stackName
              ? `${stackRowPrefix}${folderName(workspace.mainRoot)}`
              : (openedFolder ?? null)
          }
          openFolder={(folder) => pi.openWorkspace({ folder })}
          onOpenRemote={showWorkspaceDialog}
          onOpenStacks={() => setStackSetupOpen(true)}
          onOpenStack={(stackId) => pi.openWorkspace({ stackId })}
          onClose={closeFolderMenu}
          closing={!folderMenu}
          onExited={folderMenuExited}
        />
      )}
      {stackSetupOpen && (
        <DeferredDialog>
          <StackSetup
            initialFolder={openedFolder ?? null}
            onClose={() => setStackSetupOpen(false)}
            onOpen={async (stack) => {
              const failure = await pi.openWorkspace({ stackId: stack.id });
              if (!failure) setStackSetupOpen(false);
              return failure;
            }}
          />
        </DeferredDialog>
      )}
      {providerAuth && <ProviderSignIn pi={pi} />}
      {sessionPrompt}
      <AgentInstallOverlay />
    </div>
  );
}
