import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { browserAlwaysAllowed } from "@/browser/browser-always-allow";
import { setBrowserTabLock } from "@/browser/browser-client";
import { sessionBrowserProfile } from "@/browser/browser-profile";
import { browserRequestNeedsInitialAttention } from "@/browser/browser-request";
import { handleResearchRequest } from "@/browser/browser-research";
import { notifyRun, preference, trackRecovery } from "../desktop/activity";
import { folderName, remoteFolder } from "../display-path";
import {
  isCurrentUsageAccount,
  watchUsageAccounts,
} from "../models/provider-usage";
import { rememberStack } from "../workspace/stack-favorites";
import { worktreeActions } from "../worktree/pi-worktrees";
import { handleAgentConfirmation } from "./agent-confirmation";
import type { ChatImage } from "./chat-image";
import { disableQuotaRecovery, invalidateChatQuota } from "./chat-quota";
import {
  flushComposer,
  recoverComposer,
  rememberSessions,
  saveComposer,
} from "./composer-recovery";
import { settleLoop } from "./iterative-prompt";
import {
  canCloseOneOff,
  mentionCheckouts,
  otherWorkspaceSessions,
} from "./other-workspace-sessions";
import { summarizeSession } from "./pi-compaction";
import { errorText, record, type Workspace } from "./pi-events";
import {
  applyEvent,
  failStop,
  type PiEvent,
  sessionTarget,
} from "./pi-session-events";
import { readHistory } from "./pi-session-history";
import {
  canChangeSession,
  canCompose,
  canConnectProvider,
  emptySession,
  initial,
  isBlankSession,
  type Model,
} from "./pi-workspace-state";
import {
  markTraceStop,
  recordTraceEvent,
  recordTraceViewEvent,
} from "./run-trace";
import { useBranchWatch } from "./use-branch-watch";
import { usePiProvider } from "./use-pi-provider";
import { useSessionViews } from "./use-session-views";

export { notifyRun };

export function usePiWorkspace(
  conversationVisible: boolean,
  onCheckoutRunSettled: () => void,
) {
  const [state, setState] = useState(initial);
  const current = useRef(initial);
  const startupEvents = useRef<
    (PiEvent & { engineId: unknown; receivedAt: number })[]
  >([]);

  const [listenerAttempt, setListenerAttempt] = useState(0);
  const latestListenerAttempt = useRef(0);
  const restoreAttempted = useRef(false);

  // Update the command gate before another event or click can observe stale render state.
  const update = useCallback((reduce: (state: Model) => Model) => {
    const next = reduce(current.current);
    const quota = next.chatQuota;
    if (quota?.account && !isCurrentUsageAccount(quota.account)) {
      next.chatQuota = disableQuotaRecovery(quota);
    } else if (
      quota &&
      next.modelSettings &&
      next.modelSettings !== current.current.modelSettings
    ) {
      next.chatQuota = invalidateChatQuota(quota, next.modelSettings);
    }
    if (next.workspace) {
      saveComposer(current.current, next);
      trackRecovery(next.workspace, current.current, next);
    }
    current.current = next;
    setState(next);
  }, []);

  const {
    background,
    lastSessions,
    checkoutLists,
    sessionWorkspaces,
    viewing,
    updateSession,
    dispatchPrompt,
    sendPrompt,
    continueAfterLimit,
    steerPrompt,
    sendSteer,
    editSteer,
    moveQueued,
    removeQueued,
    startQueueEdit,
    finishQueueEdit,
    startLoop,
    setLoopPlan,
    stashSession,
    getSessionView,
    changeSessionHistory,
    archiveWorktreeSessions,
    refreshSessionCheckout,
    refreshSessions,
    dialogs,
  } = useSessionViews(current, update, conversationVisible);
  useEffect(
    () => watchUsageAccounts(() => update((s) => ({ ...s }))),
    [update],
  );
  useBranchWatch(
    state.workspace?.root,
    update,
    refreshSessions,
    onCheckoutRunSettled,
    Boolean(state.workspace?.stackName),
  );
  useEffect(() => {
    const unlisten = listen<{ id: string; name: string }>(
      "stack-renamed",
      ({ payload }) => {
        const rename = (workspace: Workspace) =>
          workspace.stackName && folderName(workspace.mainRoot) === payload.id
            ? { ...workspace, stackName: payload.name }
            : workspace;
        for (const [id, workspace] of sessionWorkspaces.current) {
          sessionWorkspaces.current.set(id, rename(workspace));
        }
        update((model) =>
          model.workspace
            ? { ...model, workspace: rename(model.workspace) }
            : model,
        );
      },
    );
    return () => {
      unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, [sessionWorkspaces, update]);

  const startSession = useCallback(
    async (
      sessionId?: string,
      checkout?: string,
      {
        setup = false,
        temporary = false,
        oneOff = false,
      }: {
        setup?: boolean;
        temporary?: boolean;
        oneOff?: boolean;
      } = {},
    ) => {
      const s = current.current;
      if (
        !canChangeSession(s) ||
        (checkout && s.removingWorktrees.includes(checkout)) ||
        (!setup && !s.workspace && !oneOff)
      )
        return undefined;
      const args = { sessionId, checkout, temporary, oneOff };
      startupEvents.current = [];
      update((s) => ({ ...s, operation: "start", startError: null }));
      try {
        const knownProcessId =
          s.session?.id === sessionId
            ? s.session?.processId
            : [...background.current.values()].find(
                (view) => view.session?.id === sessionId,
              )?.session?.processId;
        const preview =
          sessionId && !knownProcessId && s.workspace
            ? invoke<unknown[]>("read_session_preview", {
                checkout: checkout ?? s.workspace.root,
                sessionId,
              }).catch(() => [])
            : null;
        const result = setup
          ? await invoke<string>("start_provider_setup").then((id) => ({
              id,
              processId: id,
              workspace: s.workspace,
            }))
          : await invoke<{
              id: string;
              processId: string;
              workspace: Workspace | null;
            }>(
              oneOff ? "start_one_off_session" : "start_session",
              oneOff ? { sessionId } : { sessionId, checkout, knownProcessId },
            );
        const leaving = current.current;
        const discarded =
          leaving.session?.temporary &&
          !leaving.draft &&
          !leaving.draftImages.length &&
          !leaving.queue.length &&
          !leaving.loopPlan.prompts.some(({ text }) => text.trim()) &&
          !leaving.loopPlan.question.trim() &&
          !leaving.items.length &&
          !leaving.run &&
          !leaving.dialogs.length &&
          leaving.workspace &&
          result.workspace &&
          leaving.workspace.root !== result.workspace.root &&
          (await invoke<boolean>("change_session_history", {
            checkout: leaving.workspace.root,
            sessionId: leaving.session.id,
            action: "discardEmpty",
          }).catch(() => false));
        if (oneOff && s.workspace && s.session && !s.session.setup)
          lastSessions.current.set(s.workspace.root, [
            s.session.id,
            s.session.processId,
          ]);
        if (!discarded) stashSession();
        const cached = background.current.get(result.processId);
        const previous = [...background.current.values()].find(
          (view) => view.session?.id === result.id,
        );
        let recoveryError: string | undefined;
        const recovered =
          !previous &&
          !cached &&
          sessionId &&
          result.workspace &&
          !oneOff &&
          !setup
            ? await recoverComposer(result.id, result.processId).catch(
                (error: unknown) => {
                  recoveryError = errorText(
                    error,
                    "Could not recover the saved draft.",
                  );
                  return undefined;
                },
              )
            : undefined;
        const draft = previous?.draft ?? recovered?.draft ?? "";
        if (result.workspace && !oneOff && !setup && !temporary) {
          lastSessions.current.set(result.workspace.root, [
            result.id,
            result.processId,
          ]);
          rememberSessions(lastSessions.current);
        }
        const view = cached ?? {
          ...emptySession,
          session: {
            id: result.id,
            processId: result.processId,
            connected: true,
            ready: false,
            setup,
            resumed: Boolean(sessionId),
            temporary: temporary && !sessionId && !setup,
          },
          draft,
          items: previous?.items ?? [],
          lastMessageAt: previous?.lastMessageAt ?? null,
          lastUserMessageAt: previous?.lastUserMessageAt ?? 0,
          draftImages: previous?.draftImages ?? recovered?.draftImages ?? [],
          recoveredQueue:
            previous?.recoveredQueue ?? recovered?.recoveredQueue ?? [],
          draftedAt: previous?.draftedAt ?? 0,
          queue: previous?.queue ?? [],
          loopPlan: previous?.loopPlan ?? emptySession.loopPlan,
          notice:
            draft || previous?.draftImages.length
              ? {
                  message:
                    "Draft restored. Check the transcript before sending it.",
                  urgent: false,
                }
              : null,
        };
        const started = startupEvents.current.reduce(
          (model, { processId, event, engineId, receivedAt }) => {
            if (processId !== result.processId) return model;
            if (handleAgentConfirmation(model, event, updateSession))
              return model;
            const next = applyEvent(model, event, viewing.current);
            recordTraceViewEvent(model, next, event, engineId, receivedAt);
            return next;
          },
          view,
        );
        background.current.delete(result.processId);
        if (previous?.session)
          background.current.delete(previous.session.processId);
        update((s) => ({
          ...s,
          ...started,
          unread: !viewing.current && started.unread,
          error:
            recoveryError ??
            started.error ??
            (setup && !s.session ? s.error : null),
          workspace: result.workspace,
          ...(oneOff ? { checkouts: [], listing: false, listError: null } : {}),
          operation: null,
          dialogs: started.dialogs.filter(
            (dialog) =>
              dialog.expiresAt === undefined || dialog.expiresAt > Date.now(),
          ),
        }));
        if (preview && !started.session?.ready) {
          void preview.then((messages) => {
            if (!messages.length) return;
            updateSession(result.processId, (view) =>
              view.session?.connected &&
              !view.session.ready &&
              !view.items.length
                ? { ...view, items: readHistory(messages) }
                : view,
            );
          });
        }
        if (!setup && (!sessionId || discarded)) void refreshSessions(false);
        return result.processId;
      } catch (error) {
        update((s) => ({
          ...s,
          operation: null,
          startError: {
            args,
            setup,
            message: `Could not ${setup ? "start the Pi engine" : "prepare the session"}: ${errorText(error, "Check that the Pi engine can start and try again.")}`,
          },
        }));
        return undefined;
      } finally {
        startupEvents.current = [];
      }
    },
    [
      background,
      lastSessions,
      refreshSessions,
      stashSession,
      update,
      updateSession,
      viewing,
    ],
  );

  // A dropped idle connection may reopen once. Never resume a run or
  // repeat a prompt, and leave interrupted or cancelled sessions to the user.
  const disconnected =
    state.session?.connected === false &&
    state.session.idleDisconnect &&
    state.session.ready &&
    !state.session.setup &&
    !state.session.temporary &&
    !state.run &&
    !state.queue.length &&
    !state.replyError &&
    !state.providerAuth &&
    state.workspace &&
    remoteFolder(state.workspace.root)
      ? state.session
      : null;
  useEffect(() => {
    if (!disconnected) return;
    const timer = window.setTimeout(() => {
      const latest = current.current;
      if (
        latest.session?.processId === disconnected.processId &&
        !latest.session.connected &&
        canChangeSession(latest)
      )
        void startSession(disconnected.id, latest.workspace?.root);
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [disconnected, startSession]);

  const openWorkspace = useCallback(
    async ({
      restore = false,
      checkout,
      folder,
      stackId,
      initGit = false,
    }: {
      restore?: boolean;
      checkout?: string;
      folder?: string;
      stackId?: string;
      /** Initialize Git when the folder is not in a repository yet. */
      initGit?: boolean | undefined;
    }) => {
      if (!canChangeSession(current.current))
        return "Wait for the current action to finish.";
      update((s) => ({
        ...s,
        operation: restore ? "restore" : checkout ? "checkout" : "picker",
      }));
      try {
        const { session, workspace } = current.current;
        if (workspace && session && !session.setup)
          lastSessions.current.set(workspace.root, [
            session.id,
            session.processId,
          ]);
        const selection = await invoke<{
          workspace: Workspace;
          sessionId: string | null;
          processId: string | null;
        } | null>("open_workspace", {
          restore,
          checkout,
          folder,
          stackId,
          initGit,
          knownSessions: Object.fromEntries(lastSessions.current),
        });
        if (!selection) {
          update((s) => ({ ...s, operation: null }));
          return null;
        }
        stashSession();
        const warm = selection.processId
          ? background.current.get(selection.processId)
          : undefined;
        if (selection.processId) background.current.delete(selection.processId);
        const cachedCheckouts = checkoutLists.current.get(
          selection.workspace.mainRoot,
        );
        update((s) => ({
          ...s,
          ...(warm ?? emptySession),
          unread: !viewing.current && Boolean(warm?.unread),
          dialogs:
            warm?.dialogs.filter(
              (dialog) =>
                dialog.expiresAt === undefined || dialog.expiresAt > Date.now(),
            ) ?? [],
          operation: null,
          workspace: selection.workspace,
          checkouts: cachedCheckouts ?? [],
          listing: false,
          listError: null,
          startError: null,
        }));
        if (
          selection.sessionId &&
          !warm &&
          !(restore && preference("startup") === "project")
        )
          void startSession(selection.sessionId);
        void refreshSessions(!cachedCheckouts);
        if (stackId) rememberStack(stackId);
        return null;
      } catch (error) {
        const action = restore
          ? "restore the last workspace"
          : checkout
            ? "switch checkout"
            : "open workspace";
        const message = `Could not ${action}: ${errorText(error, "Choose a folder and try again.")}`;
        update((s) => ({
          ...s,
          operation: null,
          error: folder === undefined && !stackId ? message : s.error,
        }));
        return message;
      }
    },
    [
      background,
      checkoutLists,
      lastSessions,
      refreshSessions,
      startSession,
      stashSession,
      update,
      viewing,
    ],
  );

  useEffect(() => {
    let disposed = false;
    const isCurrent = () =>
      !disposed && listenerAttempt === latestListenerAttempt.current;
    let unlisten: (() => void) | undefined;
    void listen<unknown>("pi-event", ({ payload }) => {
      if (!isCurrent()) return;
      const envelope = record(payload);
      const event = record(envelope?.event);
      const processId = envelope?.processId;
      if (!event || typeof processId !== "string") return;
      const engineId = envelope?.engineId;
      const receivedAt = Date.now();
      if (
        event.type === "extension_ui_request" &&
        event.method === "notify" &&
        event.message === "armetiq-session-title-changed"
      ) {
        void refreshSessionCheckout(processId);
        return;
      }
      const s = current.current;
      const view =
        s.session?.processId === processId
          ? s
          : background.current.get(processId);
      if (!view) {
        // A new Pi can emit events before the host returns its process ID.
        if (s.operation === "start")
          startupEvents.current.push({
            processId,
            event,
            engineId,
            receivedAt,
          });
        return;
      }

      const workspace =
        s.session?.processId === processId
          ? s.workspace
          : sessionWorkspaces.current.get(processId);
      if (
        view.run &&
        view.session?.connected &&
        handleResearchRequest(
          event,
          sessionTarget(view.session),
          sessionBrowserProfile(workspace?.mainRoot, view.session.id),
          () => {
            const active =
              current.current.session?.processId === processId
                ? current.current
                : background.current.get(processId);
            return Boolean(
              isCurrent() &&
                active?.run &&
                !active.stopping &&
                active.session?.connected,
            );
          },
        )
      ) {
        return;
      }
      if (handleAgentConfirmation(view, event, updateSession)) return;
      const next = applyEvent(
        view,
        event,
        viewing.current && s.session?.processId === processId,
      );
      recordTraceViewEvent(view, next, event, engineId, receivedAt);
      updateSession(processId, () => next);
      const alwaysAllowBrowser = browserAlwaysAllowed();
      const needsUser = next.dialogs.some(
        (dialog) =>
          !view.dialogs.includes(dialog) &&
          browserRequestNeedsInitialAttention(dialog, alwaysAllowBrowser),
      );
      const notify = (kind: "attention" | "finished" | "failure") => {
        const lists =
          workspace?.mainRoot === s.workspace?.mainRoot
            ? s.checkouts
            : workspace && checkoutLists.current.get(workspace.mainRoot);
        const title = lists
          ?.find((c) => c.root === workspace?.root)
          ?.sessions.find((item) => item.id === view.session?.id)?.title;
        notifyRun(kind, workspace, view.session, title);
      };
      if (needsUser) notify("attention");
      if (
        view.run &&
        !next.run &&
        !view.stopping &&
        (next.error || next.replyError)
      )
        notify("failure");
      // A recall finished: send the merged steer, or the ones left after an edit.
      if (view.recall && !next.recall && next.steeringId) void sendSteer(next);
      if (
        s.session?.processId === processId &&
        s.operation === "summarize" &&
        ((event.type === "response" && event.command === "compact") ||
          !next.session?.connected)
      )
        update((state) => ({ ...state, operation: null }));
      if (view.run && !next.run) {
        void setBrowserTabLock("clear", processId).catch((error: unknown) =>
          console.error("Could not release the agent's browser tab", error),
        );
        const runRoot =
          s.session?.processId === processId
            ? s.workspace?.root
            : sessionWorkspaces.current.get(processId)?.root;
        if (runRoot && runRoot === current.current.workspace?.root)
          onCheckoutRunSettled();
        if (event.type === "agent_settled")
          void refreshSessionCheckout(processId);
      }
      // Send now: the stopped run returned its pending steers as one prompt.
      if (view.sendNow && !next.sendNow && !next.run) {
        if (view.steered.length) void dispatchPrompt(next, "queue");
        return;
      }
      // Wait for Pi to settle, not just finish one assistant turn.
      if (
        !view.run ||
        next.run ||
        view.stopping ||
        next.error ||
        event.aborted === true ||
        next.chatQuota?.confirmed
      )
        return;
      const loop = view.run.loop;
      if (loop) {
        const result = settleLoop(loop, event);
        if (!result) return;
        if ("index" in result) void dispatchPrompt(next, result);
        else {
          updateSession(processId, (s) => ({ ...s, ...result }));
          if ("notice" in result) notify("finished");
        }
      } else if (event.type === "agent_settled" || event.success === true) {
        void dispatchPrompt(next, "queue").then((sent) => {
          if (!sent && event.type === "agent_settled" && !next.replyError)
            notify("finished");
        });
      }
    })
      .then((stopListening) => {
        if (!isCurrent()) stopListening();
        else {
          unlisten = stopListening;
          update((s) => ({ ...s, listener: "ready", listenerError: null }));
          if (!restoreAttempted.current) {
            restoreAttempted.current = true;
            if (preference("startup") !== "fresh")
              void openWorkspace({ restore: true });
          }
        }
      })
      .catch((error: unknown) => {
        if (isCurrent())
          update((s) => ({
            ...s,
            listener: "failed",
            listenerError: errorText(
              error,
              "The Tauri event bridge is unavailable.",
            ),
          }));
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [
    background,
    checkoutLists,
    dispatchPrompt,
    sendSteer,
    listenerAttempt,
    onCheckoutRunSettled,
    openWorkspace,
    refreshSessionCheckout,
    sessionWorkspaces,
    update,
    updateSession,
    viewing,
  ]);

  const readState = useCallback(() => current.current, []);
  const { listProviders: loadProviders, ...provider } = usePiProvider(
    state,
    readState,
    update,
  );
  const listProviders = useCallback(() => {
    if (!canConnectProvider(current.current)) return Promise.resolve([]);
    return loadProviders();
  }, [loadProviders]);
  const startProviderSetup = useCallback(
    () => startSession(undefined, undefined, { setup: true }),
    [startSession],
  );

  function retryListener() {
    if (current.current.listener !== "failed") return;
    update((s) => ({ ...s, listener: "connecting", listenerError: null }));
    setListenerAttempt(++latestListenerAttempt.current);
  }

  async function stopRun() {
    const { session, run, stopping } = current.current;
    if (!session || !run || stopping) return;
    const target = sessionTarget(session);
    const stoppedRun = run.loop
      ? { ...run, loop: { ...run.loop, cancelled: true } }
      : run;
    update((s) => ({ ...s, run: stoppedRun, stopping: true, error: null }));
    markTraceStop(target.sessionId);
    try {
      await invoke("stop_run", target);
    } catch (error) {
      recordTraceEvent(target.sessionId, {
        type: "response",
        command: "abort",
        success: false,
      });
      updateSession(target.processId, (view) =>
        view.run === stoppedRun && view.stopping ? failStop(view, error) : view,
      );
    }
  }

  /** Stops the run and sends the pending steers right away; queued follow-ups wait. */
  function sendSteersNow() {
    const s = current.current;
    if (
      !s.steered.length ||
      s.recall ||
      s.steeringId ||
      s.sendNow ||
      s.stopping ||
      !canCompose(s)
    )
      return;
    update((view) => ({ ...view, sendNow: true }));
    void stopRun();
  }

  async function closeSavedSession(checkout: string, sessionId: string) {
    const s = current.current;
    const view = getSessionView(sessionId);
    if (!view?.session || view.session.setup)
      return "This conversation isn't open.";
    if (
      !canChangeSession(s) ||
      view.run ||
      view.dialogs.length ||
      view.providerAuth ||
      view.stopping ||
      view.steeringId
    )
      return "Finish the current activity before closing this conversation.";
    const processId = view.session.processId;
    update((model) => ({ ...model, operation: "session-history" }));
    try {
      await flushComposer(sessionId);
      await invoke("close_saved_session", { checkout, sessionId, processId });
      background.current.delete(processId);
      sessionWorkspaces.current.delete(processId);
      if (lastSessions.current.get(checkout)?.[0] === sessionId) {
        lastSessions.current.delete(checkout);
        rememberSessions(lastSessions.current);
      }
      if (s.session?.processId === processId)
        update((model) => ({ ...model, ...emptySession, startError: null }));
      await refreshSessions(false);
      return null;
    } catch (error) {
      return errorText(error, "Could not close the conversation.");
    } finally {
      update((model) => ({ ...model, operation: null }));
    }
  }

  async function closeOneOff(processId: string) {
    const state = current.current;
    if (!canChangeSession(state))
      return "Wait for the current action to finish.";
    const active = state.session?.processId === processId;
    const view = active ? state : background.current.get(processId);
    if (
      !view?.session ||
      view.session.setup ||
      (active ? state.workspace : sessionWorkspaces.current.has(processId))
    )
      return "This one-off session is no longer available.";
    if (!canCloseOneOff(view))
      return "Read the conversation and wait for it to finish before closing it.";

    update((s) => ({ ...s, operation: "session-history" }));
    try {
      await invoke("close_one_off_session", { sessionId: view.session.id });
      background.current.delete(processId);
      if (active) update((s) => ({ ...s, ...emptySession, startError: null }));
      return undefined;
    } catch (error) {
      return errorText(error, "Could not close the one-off session.");
    } finally {
      update((s) => ({ ...s, operation: null }));
    }
  }

  async function newSession(checkout?: string) {
    // An unused session is already a blank conversation, so reset it to the defaults.
    if (isBlankSession(current.current, checkout)) {
      const processId = current.current.session?.processId;
      await provider.loadModelSettings();
      document.getElementById("prompt")?.focus();
      return processId;
    }
    return startSession(undefined, checkout, {
      oneOff: !current.current.workspace,
    });
  }

  /** Switches to another workspace and resumes one of its open sessions. */
  async function openWorkspaceSession(
    workspace: Workspace,
    sessionId: string,
    processId: string,
  ) {
    lastSessions.current.set(workspace.root, [sessionId, processId]);
    if (!workspace.stackName) return openWorkspace({ folder: workspace.root });
    const stackId = folderName(workspace.mainRoot);
    if (workspace.root === workspace.mainRoot)
      return openWorkspace({ stackId });
    // A stack opens at its main root; don't resume that root's session on the way.
    lastSessions.current.delete(workspace.mainRoot);
    const failure = await openWorkspace({ stackId });
    if (!failure) await startSession(sessionId, workspace.root);
    return failure;
  }

  /** Opens a saved session, switching to its workspace first when needed. */
  async function openSavedSession(
    sessionId: string,
    root: string,
    mainRoot: string,
    stackName: string | null,
  ) {
    if (current.current.workspace?.mainRoot !== mainRoot) {
      lastSessions.current.delete(mainRoot);
      const failure = await openWorkspace(
        stackName === null
          ? { folder: mainRoot }
          : { stackId: folderName(mainRoot) },
      );
      if (failure) return failure;
    }
    await startSession(sessionId, root);
    return undefined;
  }

  /** Typing in an opened archived session restores it, so it lists as a draft. */
  function restoreDrafted() {
    const { session, workspace, checkouts, draft, draftImages } =
      current.current;
    if (!session || session.setup || !workspace) return;
    if (!draft.trim() && !draftImages.length) return;
    const checkout = workspace.root;
    const summary = checkouts
      .find(({ root }) => root === checkout)
      ?.sessions.find(({ id }) => id === session.id);
    if (!summary?.archived) return;
    const mark = (archived: boolean) =>
      update((s) => ({
        ...s,
        checkouts: s.checkouts.map((item) =>
          item.root !== checkout
            ? item
            : {
                ...item,
                sessions: item.sessions.map((entry) =>
                  entry.id === session.id ? { ...entry, archived } : entry,
                ),
              },
        ),
      }));
    mark(false);
    invoke("change_session_history", {
      checkout,
      sessionId: session.id,
      action: "restore",
    })
      .then(() => refreshSessions(false))
      .catch((error: unknown) => {
        mark(true);
        update((s) => ({
          ...s,
          error: errorText(error, "Could not restore the session."),
        }));
      });
  }

  return {
    state,
    readState,
    retryListener,
    openWorkspace,
    ...worktreeActions(readState, update, refreshSessions),
    refreshSessions,
    startSession,
    newSession,
    otherWorkspaceSessions: () =>
      otherWorkspaceSessions(
        current.current,
        background.current,
        sessionWorkspaces.current,
        checkoutLists.current,
      ),
    mentionCheckouts: () =>
      mentionCheckouts(current.current, checkoutLists.current),
    openWorkspaceSession,
    closeOneOff,
    closeSavedSession,
    hasRunningSessions: () =>
      Boolean(
        current.current.run ||
          [...background.current.values()].some((view) => view.run),
      ),
    recoverFollowUp: (id: string, discard = false) =>
      update((s) => {
        const prompt = s.recoveredQueue.find((item) => item.id === id);
        if (
          !prompt ||
          s.providerAuth ||
          (!discard && (s.draft || s.draftImages.length))
        )
          return s;
        return {
          ...s,
          recoveredQueue: s.recoveredQueue.filter((item) => item.id !== id),
          ...(!discard && {
            draft: prompt.text,
            draftImages: prompt.images,
            draftedAt: Date.now(),
          }),
        };
      }),
    openSavedSession,
    summarize: () => summarizeSession(current.current, update),
    getSessionView,
    changeSessionHistory,
    archiveWorktreeSessions,
    startProviderSetup,
    sendPrompt,
    continueAfterLimit,
    steerPrompt,
    editSteer,
    sendSteersNow,
    moveQueued,
    removeQueued,
    startQueueEdit,
    finishQueueEdit,
    startLoop,
    setLoopPlan,
    stopRun,
    ...dialogs,
    ...provider,
    listProviders,
    setDraft: (draft: string) => {
      update((s) =>
        s.providerAuth ? s : { ...s, draft, draftedAt: Date.now() },
      );
      restoreDrafted();
    },
    setDraftImages: (
      processId: string,
      change: (images: ChatImage[]) => ChatImage[],
    ) => {
      update((s) =>
        s.session?.processId === processId && !s.providerAuth
          ? {
              ...s,
              draftImages: change(s.draftImages),
              draftedAt: Date.now(),
            }
          : s,
      );
      restoreDrafted();
    },
    dismissNotice: () => update((s) => ({ ...s, notice: null })),
  };
}
