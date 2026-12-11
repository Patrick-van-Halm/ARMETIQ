import { ChevronRight, FolderOpen, Plug, Plus } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Kbd } from "@/components/ui/kbd";
import { AppHeader } from "./app-header";
import { setBrowserProfile } from "./browser/browser-client";
import { BrowserPermission } from "./browser/browser-permission";
import { readBrowserRequest } from "./browser/browser-request";
import { BrowserSidePane } from "./browser/browser-side-pane";
import {
  browserAnnotationAttachment,
  usePageAnnotations,
} from "./browser/page-annotations";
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
import { readTodosExpanded, writeTodosExpanded } from "./todos/todo-store";
import { TodosPanel } from "./todos/todos-panel";
import { useAppHotkeys } from "./use-app-hotkeys";
import { useErrorToasts } from "./use-error-toasts";
import type {
  ConsoleRun,
  RunConsoleTask,
} from "./workspace/console/console-task";
import { useFileLinks } from "./workspace/files/file-links";
import { useGitChanges } from "./workspace/files/git-changes";
import { PaneBar } from "./workspace/pane-bar";
import { ProjectSplash, useProjectSplash } from "./workspace/project-splash";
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
  const [apiMapOpen, setApiMapOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [todosOpen, setTodosOpen] = useState(readTodosExpanded);
  const [todosFocus, setTodosFocus] = useState(0);
  useEffect(() => writeTodosExpanded(todosOpen), [todosOpen]);
  // The browser sits beside the chat; Files and the Code Graph replace it, so opening one closes the others.
  // The open file fills the chat area while the Files pane keeps the tree beside it.
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [filesRefresh, setFilesRefresh] = useState(0);
  const openLinkedFile = useCallback((path: string) => {
    setBrowserOpen(false);
    setApiMapOpen(false);
    setTodosOpen(false);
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
    setTodosOpen(false);
    setFilesOpen((open) => !open);
  }, []);
  // Todos share the right-hand slot with Files; opening focuses quick-add.
  const toggleTodos = () => {
    closeFiles();
    if (!todosOpen) setTodosFocus((n) => n + 1);
    setTodosOpen(!todosOpen);
  };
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
  const conversationVisible =
    !settingsOpen && !apiMapOpen && !(filesOpen && openFile);
  const refreshFiles = useCallback(() => setFilesRefresh((n) => n + 1), []);
  const pi = usePiWorkspace(conversationVisible, refreshFiles);
  const { state } = pi;
  const openedFolder = state.workspace?.stackName
    ? undefined
    : state.workspace?.mainRoot;
  useEffect(() => {
    if (openedFolder) rememberFolder(openedFolder);
  }, [openedFolder]);
  // Each project gets its own browser sign-ins and page; agents use the active project's.
  const browserProfile = state.workspace?.mainRoot ?? "";
  // The browser and terminal stay open per project: switching restores what the new project had open.
  const [paneProject, setPaneProject] = useState(browserProfile);
  const [projectPanes, setProjectPanes] = useState(
    () => new Map<string, { browser: boolean; console: boolean }>(),
  );
  if (paneProject !== browserProfile) {
    const saved = projectPanes.get(browserProfile);
    setProjectPanes(
      new Map(projectPanes).set(paneProject, {
        browser: browserOpen,
        console: consoleOpen,
      }),
    );
    setPaneProject(browserProfile);
    setBrowserOpen(saved?.browser ?? false);
    setConsoleOpen(saved?.console ?? false);
  }
  const [readyProfile, setReadyProfile] = useState<string>();
  const browserReady = browserOpen && readyProfile === browserProfile;
  const browserMarks = usePageAnnotations(
    browserReady
      ? JSON.stringify([browserProfile, state.session?.processId])
      : null,
  );
  const browserAttachment = browserReady
    ? browserAnnotationAttachment(browserMarks)
    : undefined;
  useEffect(() => {
    let current = true;
    void setBrowserProfile(browserProfile)
      .catch((error: unknown) => {
        console.error("Could not switch the browser profile:", error);
      })
      .finally(() => {
        if (current) setReadyProfile(browserProfile);
      });
    return () => {
      current = false;
    };
  }, [browserProfile]);
  const closeSettings = useCallback(() => {
    setSettingsVisibility((visibility) =>
      visibility === "open" ? "closed" : visibility,
    );
  }, []);
  const { needsSetup, showSetupProgress, tourStep, finishTour } =
    useOnboarding(pi);
  useErrorToasts(pi, { setupScreen: needsSetup, conversationVisible });
  const { workspace, dialogs, modelSettings, providerAuth } = state;
  const [fileWorkspace, setFileWorkspace] = useState(workspace?.root);
  if (fileWorkspace !== workspace?.root) {
    setFileWorkspace(workspace?.root);
    setOpenFile(null);
  }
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
  const gitChanges = useGitChanges(workspace?.root, filesRefresh);
  const activeDialog = dialogs[0];
  const { checkouts, title } = activeSessionInfo(state, session);
  const liveText = streamText(state.blocks);
  const emptyConversation = !state.items.length && !liveText && !state.run;
  const needsProvider = Boolean(modelSettings && !modelSettings.models.length);
  const splash = useProjectSplash(state, session);

  // Agent questions render inline above the composer instead of as a modal.
  const blockingDialog =
    activeDialog?.method === "ask" ? undefined : activeDialog;
  const modalOpen = Boolean(blockingDialog || providerAuth);
  const webLink = useWebLinks();
  const browserRequest = readBrowserRequest(blockingDialog);
  const sessionPrompt =
    !providerAuth &&
    blockingDialog &&
    (browserRequest && state.session ? (
      <BrowserPermission
        key={blockingDialog.id}
        request={browserRequest}
        dialog={blockingDialog}
        owner={state.session.processId}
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
    blocked: needsSetup || modalOpen || Boolean(splash),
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
    toggleTodos: () => {
      closeFolderMenu();
      toggleTodos();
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
  const oneOffButton = (
    <Button
      variant="outline"
      aria-keyshortcuts="Control+N"
      disabled={!canSwitch}
      onClick={() =>
        void pi.startSession(undefined, undefined, { oneOff: true })
      }
    >
      <Plus aria-hidden="true" /> Start one-off session{" "}
      <Shortcut keys="Ctrl+N" />
    </Button>
  );
  const connectButton = (
    <Button onClick={() => openSettings("providers")}>
      <Plug aria-hidden="true" /> Connect provider
    </Button>
  );

  const graphOpen = apiMapOpen && Boolean(workspace);
  const viewedFile = filesOpen && workspace ? openFile : null;
  const paneOpen = graphOpen;
  const openingBrowser = (
    <p role="status" className="p-4 text-sm text-muted-foreground">
      Opening browser…
    </p>
  );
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
      {splash && <ProjectSplash {...splash} />}
      <div className="contents" inert={Boolean(splash)}>
        <WorkspaceSidebar
          pi={pi}
          checkouts={checkouts}
          settingsOpen={settingsOpen}
          onOpenSettings={openSettings}
          onOpenWorkspace={toggleFolderMenu}
          workspaceMenuOpen={folderMenu?.id === "workspace-button"}
          navigationBlocked={Boolean(folderMenu || settingsOpen || modalOpen)}
        />
        <main className="flex min-h-0 min-w-0">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {!paneOpen && (
              <AppHeader
                title={title}
                state={state}
                onRunTask={runConsoleTask}
              />
            )}
            <div className="flex min-h-0 flex-1">
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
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
                      onClose={() => setApiMapOpen(false)}
                      composer={discuss(() => setApiMapOpen(false))}
                    />
                  </Suspense>
                )}
                <div
                  className={
                    paneOpen ? "hidden" : "flex min-h-0 flex-1 flex-col"
                  }
                >
                  {viewedFile && workspace && (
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
                        key={workspace.root}
                        workspaceRoot={workspace.root}
                        canMention={Boolean(session)}
                        readOnly={isSshFolder(workspace.root)}
                        path={viewedFile}
                        refresh={filesRefresh}
                        onSaved={() => setFilesRefresh((n) => n + 1)}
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
                      oneOffButton={oneOffButton}
                      connectButton={connectButton}
                      tour={
                        tourStep && (
                          <TourProgress step={tourStep} onSkip={finishTour} />
                        )
                      }
                      mentionCheckouts={pi.mentionCheckouts()}
                      onOpenSession={pi.openSavedSession}
                      onEditSteer={pi.editSteer}
                      onSendSteersNow={pi.sendSteersNow}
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
                      changes={gitChanges}
                      onOpenFile={workspace ? openLinkedFile : undefined}
                      {...(browserAttachment && { attach: browserAttachment })}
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
                      todos={{ open: todosOpen, onToggle: toggleTodos }}
                      files={
                        workspace
                          ? { open: filesOpen, onToggle: toggleFiles }
                          : undefined
                      }
                    />
                  </div>
                </div>
              </div>
              {browserOpen && (
                <BrowserSidePane>
                  <Suspense fallback={openingBrowser}>
                    {readyProfile !== browserProfile ? (
                      openingBrowser
                    ) : (
                      <BrowserPane
                        key={browserProfile}
                        profile={browserProfile}
                        onClose={toggleBrowser}
                        onManagePresets={() => openSettings("browser")}
                        marks={browserMarks}
                        blocked={Boolean(
                          settingsOpen ||
                            providerAuth ||
                            // Browser permission overlays are detected by the viewport only when rendered.
                            (blockingDialog && !browserRequest) ||
                            webLink.pending ||
                            shownFolderMenu ||
                            workspaceDialog.open ||
                            stackSetupOpen,
                        )}
                      />
                    )}
                  </Suspense>
                </BrowserSidePane>
              )}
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
          {filesOpen && workspace && (
            <Suspense
              fallback={
                <p role="status" className="p-4 text-sm text-muted-foreground">
                  Opening files…
                </p>
              }
            >
              <FilesPane
                key={workspace.root}
                workspaceRoot={workspace.root}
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
                changes={gitChanges}
                stack={Boolean(workspace.stackName)}
              />
            </Suspense>
          )}
          {todosOpen && (
            <TodosPanel
              pi={pi}
              focusRequest={todosFocus}
              onLaunched={() => {
                setBrowserOpen(false);
                setApiMapOpen(false);
              }}
              onClose={() => setTodosOpen(false)}
            />
          )}
        </main>
      </div>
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
            onOpenFolder={(folder, initGit) =>
              pi.openWorkspace({ folder, initGit })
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
          openFolder={(folder, initGit) =>
            pi.openWorkspace({ folder, initGit })
          }
          onOneOff={() => {
            closeFolderMenu();
            void pi.startSession(undefined, undefined, { oneOff: true });
          }}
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
