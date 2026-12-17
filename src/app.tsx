import { ChevronRight, FolderOpen, Plug, Plus } from "lucide-react";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Kbd } from "@/components/ui/kbd";
import { AppHeader } from "./app-header";
import { setBrowserProfile } from "./browser/browser-client";
import { BrowserPermission } from "./browser/browser-permission";
import { sessionBrowserProfile } from "./browser/browser-profile";
import { readBrowserRequest } from "./browser/browser-request";
import { useBrowserDevUrls } from "./browser/browser-workspace";
import {
  browserAnnotationAttachment,
  usePageAnnotations,
} from "./browser/page-annotations";
import { useWebLinks, WebLinkPrompt } from "./browser/web-links";
import { Button } from "./components/ui/button";
import { DeferredDialog } from "./components/ui/deferred-dialog";
import { ConversationComposer } from "./conversation/conversation-composer";
import { ConversationError } from "./conversation/conversation-error";
import { ConversationTranscript } from "./conversation/conversation-transcript";
import { PiDialogPrompt } from "./conversation/pi-dialog";
import { CommandDialog } from "./desktop/command-dialog";
import { useDesktopEvents } from "./desktop/use-desktop-events";
import { useWindowLifecycle } from "./desktop/use-window-lifecycle";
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
import { ConsoleDock } from "./shell/console-dock";
import {
  BrowserPane,
  CodeGraphPane,
  FilesPane,
  FileViewer,
  Opening,
  SettingsDialog,
  StackSetup,
  WorkspaceDialog,
} from "./shell/lazy-panes";
import { usePaneLayout, usePanePersistence } from "./shell/use-pane-layout";
import type { TodoCapture } from "./todos/todo-capture";
import { TodosPanel } from "./todos/todos-panel";
import { type DesktopPage, useAppHotkeys } from "./use-app-hotkeys";
import { useErrorToasts } from "./use-error-toasts";
import {
  type GraphContextItem,
  graphSelectionAttachment,
} from "./workspace/code-graph/graph-context";
import type {
  ConsoleRun,
  RunConsoleTask,
} from "./workspace/console/console-task";
import { useFileLinks } from "./workspace/files/file-links";
import { useGitChanges } from "./workspace/files/git-changes";
import { useWorkspaceFiles } from "./workspace/files/workspace-files";
import { PaneBar } from "./workspace/pane-bar";
import { ProjectSplash, useProjectSplash } from "./workspace/project-splash";
import { rememberFolder } from "./workspace/recent-folders";
import { SidePane } from "./workspace/side-pane";
import {
  lastStackMember,
  memberKey,
  rememberStackMember,
  type Stack,
} from "./workspace/stack/stack-members";
import { useFolderMenu } from "./workspace/use-folder-menu";
import { WorkspaceMenu } from "./workspace/workspace-menu";
import { stackRowPrefix } from "./workspace/workspace-menu-list";
import { folderName, WorkspaceSidebar } from "./workspace/workspace-sidebar";

function Shortcut({ keys }: { keys: string }) {
  return (
    <Kbd className="ml-1 border-primary-foreground/20 bg-primary-foreground/10 text-current/70">
      {keys}
    </Kbd>
  );
}

export function App() {
  const layout = usePaneLayout();
  const {
    browserOpen,
    apiMapOpen,
    filesOpen,
    todosOpen,
    consoleOpen,
    todosFocus,
    setApiMapOpen,
    setBrowserOpen,
    setConsoleOpen,
    showFiles,
    showPreview,
    closeFiles,
    toggleFiles,
    toggleBrowser,
    showBrowser,
    toggleApiMap,
    showTodos,
    toggleTodos,
    toggleConsole,
  } = layout;
  // Cards selected in the Code Graph go with the next message; sending clears them.
  const [graphItems, setGraphItems] = useState<GraphContextItem[]>([]);
  const [graphSent, setGraphSent] = useState(0);
  const [todoCapture, setTodoCapture] = useState<TodoCapture | null>(null);
  const [fileWorkspace, setFileWorkspace] = useState<string>();
  const files = useWorkspaceFiles(fileWorkspace);
  const { path: openFile, open: openPath } = files;
  const [openQuick, setOpenQuick] = useState(0);
  // The file preview covers the chat column until the user shows the chat again.
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [filesRefresh, setFilesRefresh] = useState(0);
  const openLinkedFile = useCallback(
    (...args: Parameters<typeof openPath>) => {
      showPreview();
      openPath(...args);
    },
    [openPath, showPreview],
  );
  function captureTodo(source: TodoCapture) {
    setTodoCapture(source);
    showTodos();
  }
  const [consoleWorkspaces, setConsoleWorkspaces] = useState(
    () => new Map<string, ConsoleRun | undefined>(),
  );
  const runConsoleTask: RunConsoleTask = (cwd, task) => {
    const run = { id: crypto.randomUUID(), cwd, task };
    setConsoleWorkspaces((current) => new Map(current).set(cwd, run));
    setConsoleOpen(true);
  };
  const [settingsVisibility, setSettingsVisibility] = useState<
    "unopened" | "open" | "closed"
  >("unopened");
  const settingsOpen = settingsVisibility === "open";
  const [settingsTab, setSettingsTab] = useState<SettingsTab>();
  const openSettings = useCallback((tab?: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsVisibility("open");
  }, []);
  const [stackSetup, setStackSetup] = useState<Stack | "new" | null>(null);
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
  const [page, setPage] = useState<DesktopPage | null>(null);
  const conversationVisible = !page && !settingsOpen;
  const refreshFiles = useCallback(() => setFilesRefresh((n) => n + 1), []);
  const pi = usePiWorkspace(conversationVisible, refreshFiles);
  const { state } = pi;
  const openedFolder = state.workspace?.stackName
    ? undefined
    : state.workspace?.mainRoot;
  useEffect(() => {
    if (openedFolder) rememberFolder(openedFolder);
  }, [openedFolder]);
  const browserProfile = sessionBrowserProfile(
    state.workspace?.mainRoot,
    state.session?.setup ? undefined : state.session?.id,
  );
  usePanePersistence(state.workspace?.root, browserProfile, layout);
  // A stable membership key avoids native calls for every streamed token.
  const runningProfiles = JSON.stringify(
    pi.runningProfiles(state, browserProfile),
  );
  useBrowserDevUrls(browserProfile);
  useWindowLifecycle(pi);
  const [selection, setSelection] = useState<{
    profile: string;
    ready: boolean;
  }>();
  if (selection && selection.profile !== browserProfile)
    setSelection(undefined);
  const browserReady = browserOpen && selection?.ready;
  const browserMarks = usePageAnnotations(
    selection?.ready
      ? JSON.stringify([browserProfile, state.session?.processId])
      : null,
  );
  const browserAttachment = browserReady
    ? browserAnnotationAttachment(browserMarks)
    : undefined;
  useEffect(() => {
    let current = true;
    void setBrowserProfile(browserProfile, JSON.parse(runningProfiles)).then(
      () => {
        if (current) setSelection({ profile: browserProfile, ready: true });
      },
      (error: unknown) => {
        console.error("Could not switch the browser profile:", error);
        if (current) setSelection({ profile: browserProfile, ready: false });
      },
    );
    return () => {
      current = false;
    };
  }, [browserProfile, runningProfiles]);
  const closeSettings = useCallback(() => {
    setSettingsVisibility((visibility) =>
      visibility === "open" ? "closed" : visibility,
    );
  }, []);
  const [browse, setBrowse] = useState(false);
  const {
    needsSetup: setupRequired,
    showSetupProgress,
    tourStep,
    finishTour,
  } = useOnboarding(pi);
  const needsSetup = setupRequired && !browse;
  useErrorToasts(pi, { setupScreen: needsSetup, conversationVisible });
  const { workspace, dialogs, modelSettings, providerAuth } = state;
  const [stackMember, setStackMember] = useState(
    () => lastStackMember(workspace) ?? null,
  );
  if (fileWorkspace !== workspace?.root) {
    setFileWorkspace(workspace?.root);
    setTodoCapture(null);
    setStackMember(lastStackMember(workspace) ?? null);
  }
  const members = workspace?.stackMembers;
  const target = members?.find(({ label }) => label === stackMember);
  const consoleRoot = workspace?.stackName ? target?.root : workspace?.root;
  const consoleToggle = workspace ? toggleConsole : undefined;
  if (consoleOpen && consoleRoot && !consoleWorkspaces.has(consoleRoot)) {
    setConsoleWorkspaces(
      new Map(consoleWorkspaces).set(consoleRoot, undefined),
    );
  }
  const session = state.session?.setup ? null : state.session;
  useFileLinks(workspace?.root, openLinkedFile, workspace?.stackMembers);
  const canSwitch = canChangeSession(state);
  const gitChanges = useGitChanges(workspace?.root, filesRefresh, stackMember);
  const changeStackMember = (member: string | null) => {
    // Do not launch a new shell (especially a remote one) just by browsing files.
    if (member !== stackMember && consoleRoot) setConsoleOpen(false);
    rememberStackMember(workspace, member);
    setStackMember(member);
    if (member && openFile && !openFile.startsWith(member + "/")) files.close();
  };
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
  // Keep the same request mounted across switches, including while a click is in flight.
  const pending = pi.backgroundDialogs();
  if (browserRequest && blockingDialog && state.session) {
    pending.push({
      owner: state.session.processId,
      profile: browserProfile,
      dialog: blockingDialog,
    });
  }
  const sessionPrompt = (
    <>
      {!providerAuth && blockingDialog && !browserRequest && (
        <PiDialogPrompt
          key={blockingDialog.id}
          request={blockingDialog}
          onAnswer={pi.answerDialog}
          onExpire={pi.dismissDialog}
        />
      )}
      {pending.map(({ owner, profile, dialog }) => {
        const request = readBrowserRequest(dialog);
        return (
          request && (
            <BrowserPermission
              key={JSON.stringify([owner, dialog.id])}
              profile={profile}
              request={request}
              dialog={dialog}
              owner={owner}
              foreground={dialog === blockingDialog && !providerAuth}
              onWaiting={pi.setBrowserWaiting}
              onAnswer={pi.answerDialog}
              onShow={() => {
                if (pi.readState().session?.processId === owner) showBrowser();
              }}
            />
          )
        );
      })}
    </>
  );
  function draftText(text: string, mode?: "replace" | "append") {
    const draft = pi.readState().draft.trimEnd();
    if (mode === "replace") pi.setDraft(text);
    else if (!draft.endsWith(text))
      pi.setDraft([draft, text].filter(Boolean).join("\n\n"));
    requestAnimationFrame(() => document.getElementById("prompt")?.focus());
  }
  function showChat() {
    closeSettings();
    setPreviewExpanded(false);
  }
  const navigate = useDesktopEvents(
    pi,
    setPage,
    showBrowser,
    draftText,
    (detail) => captureTodo({ ...detail, kind: "selection" }),
    showChat,
  );
  const commands = useAppHotkeys({
    setPage,
    showChat,
    hasSession: Boolean(session),
    quickOpen: () => {
      showFiles();
      setOpenQuick((n) => n + 1);
    },
    blocked: needsSetup || modalOpen || Boolean(splash),
    canSwitch,
    hasWorkspace: Boolean(workspace),
    toggleBrowser,
    toggleApiMap,
    toggleFiles,
    toggleFileExpand: openFile
      ? () => setPreviewExpanded((expanded) => !expanded)
      : undefined,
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
        <ProviderSetup
          pi={pi}
          showProgress={showSetupProgress}
          onBrowse={() => setBrowse(true)}
        />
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
    <Button
      onClick={() =>
        setupRequired ? setBrowse(false) : openSettings("providers")
      }
    >
      <Plug aria-hidden="true" /> Connect provider
    </Button>
  );

  const graphOpen = apiMapOpen && Boolean(workspace);
  const viewedFile =
    !browserOpen &&
    !graphOpen &&
    !todosOpen &&
    fileWorkspace === workspace?.root
      ? openFile
      : null;
  if (!graphOpen && graphItems.length) setGraphItems([]);
  // Closing or collapsing the preview gives the chat its space back.
  if (previewExpanded && !(viewedFile && workspace)) setPreviewExpanded(false);
  const fileExpanded = previewExpanded && Boolean(viewedFile && workspace);
  const graphAttachment = graphOpen
    ? graphSelectionAttachment(graphItems, () => {
        setGraphItems([]);
        setGraphSent((n) => n + 1);
      })
    : undefined;
  const attachment = graphAttachment ?? browserAttachment;
  const openingBrowser =
    selection?.ready === false ? (
      <p role="alert" className="p-4 text-sm">
        Could not open this session’s browser.
      </p>
    ) : (
      <Opening what="browser" />
    );

  return (
    <div className="h-full overflow-clip">
      {splash && <ProjectSplash {...splash} />}
      <div className="flex h-full" inert={Boolean(splash)}>
        <SidePane
          label="Resize workspace sidebar"
          widthKey="armetiq:sidebar-width"
          left
        >
          <WorkspaceSidebar
            pi={pi}
            checkouts={checkouts}
            settingsOpen={settingsOpen}
            onOpenSettings={openSettings}
            onOpenWorkspace={toggleFolderMenu}
            workspaceMenuOpen={folderMenu?.id === "workspace-button"}
            navigationBlocked={Boolean(folderMenu || settingsOpen || modalOpen)}
          />
        </SidePane>
        <main className="flex min-h-0 min-w-0 flex-1 has-[>[data-stacked]]:flex-col">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <AppHeader
              onCommands={() => setPage("commands")}
              {...(session && { onDraftStackRetry: draftText })}
              title={title}
              state={state}
              onRunTask={runConsoleTask}
              stackMember={stackMember}
              onStackMemberChange={changeStackMember}
              commandRoot={consoleRoot}
              refresh={filesRefresh}
            />
            <div className="flex min-h-0 flex-1 has-[>[data-stacked]]:flex-col">
              <div
                className={`min-h-0 min-w-0 flex-1 flex-col ${fileExpanded ? "hidden" : "flex"}`}
              >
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
                  onDraft={draftText}
                  onOpenSession={pi.openSavedSession}
                  onEditSteer={pi.editSteer}
                  onSendSteersNow={pi.sendSteersNow}
                  onOpenFile={workspace && session ? openLinkedFile : undefined}
                />
                <ConversationError
                  pi={pi}
                  session={session}
                  canSwitch={canSwitch}
                />
                {state.recoveredQueue.length > 0 && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setPage("recovery")}
                  >
                    Review {state.recoveredQueue.length} paused{" "}
                    {state.recoveredQueue.length === 1
                      ? "follow-up"
                      : "follow-ups"}
                  </Button>
                )}
                {session && (
                  <ConversationComposer
                    pi={pi}
                    needsProvider={needsProvider}
                    emptyConversation={emptyConversation}
                    connectButton={connectButton}
                    changes={gitChanges.files}
                    stackMember={stackMember}
                    onOpenFile={workspace ? openLinkedFile : undefined}
                    {...(attachment && { attach: attachment })}
                  />
                )}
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
              {viewedFile && workspace && (
                <SidePane
                  label="Resize file preview"
                  widthKey="armetiq:preview-pane-width"
                  defaultWidth={480}
                  expanded={fileExpanded}
                >
                  <Suspense fallback={<Opening what="file" />}>
                    <FileViewer
                      files={files}
                      key={workspace.root}
                      workspaceRoot={workspace.root}
                      onCaptureTodo={captureTodo}
                      canMention={Boolean(session)}
                      readOnly={isSshFolder(workspace.root)}
                      path={viewedFile}
                      refresh={filesRefresh}
                      onSaved={() => setFilesRefresh((n) => n + 1)}
                      onClose={() => files.close()}
                      expanded={fileExpanded}
                      onToggleExpand={() => setPreviewExpanded(!fileExpanded)}
                    />
                  </Suspense>
                </SidePane>
              )}
              {graphOpen && workspace && (
                <SidePane
                  label="Resize Code Graph"
                  widthKey="armetiq:code-graph-pane-width"
                >
                  <Suspense fallback={<Opening what="Code Graph" />}>
                    <CodeGraphPane
                      stackMembers={workspace.stackMembers}
                      key={workspace.root}
                      workspaceRoot={workspace.root}
                      selected={graphItems}
                      clearRequest={graphSent}
                      onSelectionChange={setGraphItems}
                      onClose={() => setApiMapOpen(false)}
                    />
                  </Suspense>
                </SidePane>
              )}
              {browserOpen && (
                <SidePane
                  label="Resize browser"
                  widthKey="armetiq:browser-pane-width"
                >
                  <Suspense fallback={openingBrowser}>
                    {!selection?.ready ? (
                      openingBrowser
                    ) : (
                      <BrowserPane
                        onCaptureTodo={workspace ? captureTodo : undefined}
                        key={browserProfile}
                        profile={browserProfile}
                        onClose={toggleBrowser}
                        onManagePresets={() => openSettings("browser")}
                        marks={browserMarks}
                        blocked={Boolean(
                          splash ||
                            settingsOpen ||
                            providerAuth ||
                            // Browser permission overlays are detected by the viewport only when rendered.
                            (blockingDialog && !browserRequest) ||
                            webLink.pending ||
                            shownFolderMenu ||
                            workspaceDialog.open ||
                            stackSetup,
                        )}
                      />
                    )}
                  </Suspense>
                </SidePane>
              )}
            </div>
            <ConsoleDock
              open={consoleOpen}
              members={members}
              root={consoleRoot}
              runs={consoleWorkspaces}
              onPickMember={changeStackMember}
              onToggle={toggleConsole}
            />
          </div>
          {filesOpen && workspace && (
            <SidePane
              label="Resize Files"
              widthKey="armetiq:files-pane-width"
              defaultWidth={294}
            >
              <Suspense fallback={<Opening what="files" />}>
                <FilesPane
                  key={workspace.root}
                  workspaceRoot={workspace.root}
                  openFile={openFile}
                  openQuick={openQuick}
                  onQuickOpenHandled={() => setOpenQuick(0)}
                  onOpenFile={files.open}
                  readOnly={isSshFolder(workspace.root)}
                  onChange={(change) => {
                    if (change) files.change(change);
                    setFilesRefresh((n) => n + 1);
                  }}
                  refresh={filesRefresh}
                  onRefresh={() => setFilesRefresh((n) => n + 1)}
                  onClose={closeFiles}
                  changes={gitChanges}
                  stack={Boolean(workspace.stackName)}
                  stackMember={stackMember}
                />
              </Suspense>
            </SidePane>
          )}
          {todosOpen && (
            <SidePane
              label="Resize Todos"
              widthKey="armetiq:todos-pane-width"
              defaultWidth={294}
            >
              <TodosPanel
                pi={pi}
                stackMember={stackMember}
                capture={todoCapture}
                onClearCapture={() => setTodoCapture(null)}
                focusRequest={todosFocus}
                onLaunched={() => {
                  setBrowserOpen(false);
                  setApiMapOpen(false);
                }}
                onClose={toggleTodos}
              />
            </SidePane>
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
          onOpenStacks={setStackSetup}
          onOpenStack={(stackId) => pi.openWorkspace({ stackId })}
          onClose={closeFolderMenu}
          closing={!folderMenu}
          onExited={folderMenuExited}
        />
      )}
      {stackSetup && (
        <DeferredDialog>
          <StackSetup
            key={stackSetup === "new" ? "new" : stackSetup.id}
            editing={stackSetup === "new" ? null : stackSetup}
            onEdit={setStackSetup}
            initialFolder={openedFolder ?? null}
            onClose={() => setStackSetup(null)}
            onOpen={async (stack) => {
              let failure: string | null = null;
              if (stackSetup === "new") {
                failure = await pi.openWorkspace({ stackId: stack.id });
              } else if (
                workspace?.stackName &&
                folderName(workspace.mainRoot) === stack.id
              ) {
                if (!workspace.linked) {
                  const kept = new Set(stack.members.map(memberKey));
                  stackSetup.members.forEach((repo, index) => {
                    const member = workspace.stackMembers?.[index];
                    if (!member || kept.has(memberKey(repo))) return;
                    files.change({ path: member.label, target: null });
                    if (member.label === stackMember) changeStackMember(null);
                  });
                  refreshFiles();
                }
                failure = await pi.openWorkspace({ checkout: workspace.root });
              }
              if (!failure) setStackSetup(null);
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
      {page && (
        <CommandDialog
          key={page}
          page={page}
          commands={commands}
          close={() => setPage(null)}
          pi={pi}
          navigate={navigate}
        />
      )}
      <AgentInstallOverlay />
    </div>
  );
}
