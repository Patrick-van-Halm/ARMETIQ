import { ChevronRight, FolderOpen, Plug, Plus } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Kbd } from "@/components/ui/kbd";
import { AppHeader } from "./app-header";
import {
  BrowserPermission,
  readBrowserRequest,
} from "./browser/browser-permission";
import { useWebLinks, WebLinkPrompt } from "./browser/web-links";
import { Button } from "./components/ui/button";
import { DeferredDialog, lazyDialog } from "./components/ui/deferred-dialog";
import { ConversationComposer } from "./conversation/conversation-composer";
import { ConversationError } from "./conversation/conversation-error";
import { ConversationTranscript } from "./conversation/conversation-transcript";
import {
  DiscussComposer,
  type DiscussContext,
} from "./conversation/discuss-composer";
import { PiDialogPrompt } from "./conversation/pi-dialog";
import { isSshFolder } from "./display-path";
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
import { TodosDialog } from "./todos/todos-dialog";
import { useAppHotkeys } from "./use-app-hotkeys";
import { useErrorToasts } from "./use-error-toasts";
import type {
  ConsoleRun,
  RunConsoleTask,
} from "./workspace/console/console-task";
import { useFileLinks } from "./workspace/files/file-links";
import { PaneBar } from "./workspace/pane-bar";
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
const CodeGraphPane = lazy(() =>
  import("./workspace/code-graph/code-graph-pane").then(
    ({ CodeGraphPane }) => ({ default: CodeGraphPane }),
  ),
);
const FilesPane = lazy(() =>
  import("./workspace/files/files-pane").then(({ FilesPane }) => ({
    default: FilesPane,
  })),
);
const FileViewer = lazy(() =>
  import("./workspace/files/file-viewer").then(({ FileViewer }) => ({
    default: FileViewer,
  })),
);
const ConsolePane = lazy(() => import("./workspace/console/console-pane"));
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
  const [researchView, setResearchView] = useState(false);
  const [apiMapOpen, setApiMapOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [todosOpen, setTodosOpen] = useState(false);
  // Files, the browser and the Code Graph fill the same space, so opening one closes the others.
  // The open file fills the chat area while the Files pane keeps the tree beside it.
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [filesRefresh, setFilesRefresh] = useState(0);
  const openLinkedFile = useCallback((path: string) => {
    setBrowserOpen(false);
    setApiMapOpen(false);
    setFilesOpen(true);
    setOpenFile(path);
  }, []);
  const closeFiles = useCallback(() => {
    setOpenFile(null);
    setFilesOpen(false);
  }, []);
  const toggleBrowser = useCallback(() => {
    closeFiles();
    setApiMapOpen(false);
    setBrowserOpen((open) => !open);
  }, [closeFiles]);
  const showBrowser = useCallback(() => {
    closeFiles();
    setApiMapOpen(false);
    setResearchView(false);
    setBrowserOpen(true);
  }, [closeFiles]);
  const toggleApiMap = useCallback(() => {
    closeFiles();
    setBrowserOpen(false);
    setApiMapOpen((open) => !open);
  }, [closeFiles]);
  const toggleFiles = useCallback(() => {
    setBrowserOpen(false);
    setApiMapOpen(false);
    setOpenFile(null);
    setFilesOpen((open) => !open);
  }, []);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleWorkspaces, setConsoleWorkspaces] = useState(
    () => new Map<string, ConsoleRun | undefined>(),
  );
  const runConsoleTask: RunConsoleTask = (cwd, task) => {
    const run = { id: crypto.randomUUID(), cwd, task };
    setConsoleWorkspaces((current) => new Map(current).set(cwd, run));
    setConsoleOpen(true);
  };
  const toggleConsole = useCallback(() => {
    setConsoleOpen((open) => !open);
  }, []);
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
  const consoleRoot = workspace?.root;
  const consoleToggle = workspace ? toggleConsole : undefined;
  if (consoleOpen && consoleRoot && !consoleWorkspaces.has(consoleRoot)) {
    setConsoleWorkspaces(
      new Map(consoleWorkspaces).set(consoleRoot, undefined),
    );
  }
  const session = state.session?.setup ? null : state.session;
  useFileLinks(
    workspace && session ? workspace.root : undefined,
    openLinkedFile,
  );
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
  const webLink = useWebLinks();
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
    toggleFiles,
    toggleConsole: consoleToggle,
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
    openTodos: () => {
      closeFolderMenu();
      setTodosOpen(true);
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

  const graphOpen = apiMapOpen && Boolean(workspace);
  const viewedFile = filesOpen && workspace && session ? openFile : null;
  const paneOpen = browserOpen || graphOpen;
  // Panes that take the chat area send through their own composer, then show the chat.
  const discuss = (onSent: () => void) => (context: DiscussContext) =>
    session && (
      <DiscussComposer
        pi={pi}
        needsProvider={needsProvider}
        connectButton={connectButton}
        context={context}
        onSent={onSent}
      />
    );

  return (
    <div className="grid h-full grid-cols-[minmax(10rem,32%)_minmax(0,1fr)] overflow-clip sm:grid-cols-[15rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)]">
      <WorkspaceSidebar
        pi={pi}
        checkouts={checkouts}
        settingsOpen={settingsOpen}
        onOpenSettings={openSettings}
        onOpenTodos={() => setTodosOpen(true)}
        onOpenWorkspace={toggleFolderMenu}
        workspaceMenuOpen={folderMenu?.id === "workspace-button"}
        navigationBlocked={Boolean(folderMenu || settingsOpen || modalOpen)}
      />
      <main className="flex min-h-0 min-w-0">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!paneOpen && (
            <AppHeader title={title} state={state} onRunTask={runConsoleTask} />
          )}
          <div className="flex min-h-0 flex-1">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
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
                    research={researchView}
                    onSelectView={setResearchView}
                    onClose={toggleBrowser}
                    composer={discuss(() => setBrowserOpen(false))}
                    blocked={Boolean(
                      settingsOpen ||
                        modalOpen ||
                        webLink.pending ||
                        shownFolderMenu ||
                        workspaceDialog.open ||
                        stackSetupOpen,
                    )}
                  />
                </Suspense>
              )}
              {graphOpen && workspace && (
                <Suspense
                  fallback={
                    <p
                      role="status"
                      className="p-4 text-sm text-muted-foreground"
                    >
                      Opening Code Graph…
                    </p>
                  }
                >
                  <CodeGraphPane
                    key={workspace.root}
                    stack={Boolean(workspace.stackName)}
                    onClose={() => setApiMapOpen(false)}
                    composer={discuss(() => setApiMapOpen(false))}
                  />
                </Suspense>
              )}
              <div
                className={paneOpen ? "hidden" : "flex min-h-0 flex-1 flex-col"}
              >
                {viewedFile && session && (
                  <Suspense
                    fallback={
                      <p
                        role="status"
                        className="p-4 text-sm text-muted-foreground"
                      >
                        Opening file…
                      </p>
                    }
                  >
                    <FileViewer
                      sessionId={session.id}
                      processId={session.processId}
                      path={viewedFile}
                      refresh={filesRefresh}
                      onClose={() => setOpenFile(null)}
                    />
                  </Suspense>
                )}
                <div className={viewedFile ? "hidden" : "contents"}>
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
                    mentionCheckouts={
                      workspace?.stackName ? null : pi.mentionCheckouts()
                    }
                    onOpenSession={pi.openSavedSession}
                    onOpenFile={
                      workspace && session ? openLinkedFile : undefined
                    }
                  />
                  <ConversationError
                    pi={pi}
                    session={session}
                    canSwitch={canSwitch}
                  />
                </div>
                {session && !paneOpen && (
                  <ConversationComposer
                    pi={pi}
                    needsProvider={needsProvider}
                    emptyConversation={emptyConversation}
                    connectButton={connectButton}
                  />
                )}
              </div>
              <div className="shrink-0 px-4 pb-2 sm:px-6">
                <div className="mx-auto max-w-3xl">
                  <PaneBar
                    apiMap={
                      workspace
                        ? { open: apiMapOpen, onToggle: toggleApiMap }
                        : undefined
                    }
                    console={
                      consoleToggle && {
                        open: consoleOpen,
                        onToggle: consoleToggle,
                      }
                    }
                    browser={{ open: browserOpen, onToggle: toggleBrowser }}
                    files={
                      workspace && session
                        ? { open: filesOpen, onToggle: toggleFiles }
                        : undefined
                    }
                  />
                </div>
              </div>
            </div>
          </div>
          {/* Keep each opened workspace mounted so switching doesn't stop its shells. */}
          {Array.from(consoleWorkspaces, ([root, run]) => (
            <div
              key={root}
              hidden={!consoleOpen || root !== consoleRoot}
              className="h-[clamp(8rem,29%,18rem)] shrink-0"
            >
              <Suspense
                fallback={
                  <p
                    role="status"
                    className="border-t border-border p-3 text-sm text-muted-foreground"
                  >
                    Opening terminal…
                  </p>
                }
              >
                <ConsolePane cwd={root} onHide={toggleConsole} run={run} />
              </Suspense>
            </div>
          ))}
        </div>
        {filesOpen && workspace && session && (
          <Suspense
            fallback={
              <p role="status" className="p-4 text-sm text-muted-foreground">
                Opening files…
              </p>
            }
          >
            <FilesPane
              key={`${workspace.root}:${session.id}:${session.processId}`}
              sessionId={session.id}
              processId={session.processId}
              openFile={openFile}
              onOpenFile={setOpenFile}
              readOnly={isSshFolder(workspace.root)}
              onChange={(change) => {
                if (change) {
                  setOpenFile((current) => {
                    if (
                      !current ||
                      (current !== change.path &&
                        !current.startsWith(`${change.path}/`))
                    )
                      return current;
                    return change.target === null
                      ? null
                      : `${change.target}${current.slice(change.path.length)}`;
                  });
                }
                setFilesRefresh((n) => n + 1);
              }}
              refresh={filesRefresh}
              onRefresh={() => setFilesRefresh((n) => n + 1)}
              onClose={closeFiles}
            />
          </Suspense>
        )}
      </main>
      {todosOpen && (
        <TodosDialog
          pi={pi}
          onClose={() => setTodosOpen(false)}
          onLaunched={() => {
            closeFiles();
            setBrowserOpen(false);
            setApiMapOpen(false);
            setTodosOpen(false);
          }}
        />
      )}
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
            onOpenFolder={(folder) => pi.openWorkspace({ folder })}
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
      {webLink.pending && (
        <WebLinkPrompt
          url={webLink.pending}
          onClose={webLink.close}
          onShowBrowser={showBrowser}
        />
      )}
      <AgentInstallOverlay />
    </div>
  );
}
