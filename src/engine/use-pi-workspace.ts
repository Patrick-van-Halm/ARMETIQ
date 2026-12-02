import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { worktreeActions } from "../worktree/pi-worktrees";
import type { ChatImage } from "./chat-image";
import { settleLoop } from "./iterative-prompt";
import { summarizeSession } from "./pi-compaction";
import {
  claudeLimitReply,
  type DialogAnswer,
  errorText,
  type PiDialog,
  record,
  type Workspace,
} from "./pi-events";
import {
  applyEvent,
  failStop,
  type PiEvent,
  sessionTarget,
} from "./pi-session-events";
import {
  canChangeSession,
  emptySession,
  initial,
  isBlankSession,
  type Model,
} from "./pi-workspace-state";
import { usePiProvider } from "./use-pi-provider";
import { stampSessionActivity, useSessionViews } from "./use-session-views";

export function usePiWorkspace(conversationVisible: boolean) {
  const [state, setState] = useState(initial);
  const current = useRef(initial);
  const startupEvents = useRef<PiEvent[]>([]);

  const [listenerAttempt, setListenerAttempt] = useState(0);
  const latestListenerAttempt = useRef(0);
  const restoreAttempted = useRef(false);

  // Update the command gate before another event or click can observe stale render state.
  const update = useCallback((reduce: (state: Model) => Model) => {
    const next = stampSessionActivity(current.current, reduce(current.current));
    current.current = next;
    setState(next);
  }, []);

  const {
    background,
    viewing,
    updateSession,
    dispatchPrompt,
    sendPrompt,
    continueAfterLimit,
    steerPrompt,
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
    refreshSessions,
  } = useSessionViews(current, update, conversationVisible);

  const startSession = useCallback(
    async (
      sessionId?: string,
      checkout?: string,
      { setup = false, temporary = false } = {},
    ) => {
      const s = current.current;
      if (!canChangeSession(s) || (!setup && !s.workspace)) return;
      const args = { sessionId, checkout, temporary };
      startupEvents.current = [];
      update((s) => ({ ...s, operation: "start", startError: null }));
      try {
        const knownProcessId =
          s.session?.id === sessionId
            ? s.session?.processId
            : [...background.current.values()].find(
                (view) => view.session?.id === sessionId,
              )?.session?.processId;
        const result = setup
          ? await invoke<string>("start_provider_setup").then((id) => ({
              id,
              processId: id,
              workspace: s.workspace,
            }))
          : await invoke<{
              id: string;
              processId: string;
              workspace: Workspace;
            }>("start_session", { ...args, knownProcessId });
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
        if (!discarded) stashSession();
        const cached = background.current.get(result.processId);
        const previous = [...background.current.values()].find(
          (view) => view.session?.id === result.id,
        );
        const draft = previous?.draft ?? "";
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
          lastActivityAt: previous?.lastActivityAt ?? 0,
          draftImages: previous?.draftImages ?? [],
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
          (model, { processId, event }) =>
            processId === result.processId
              ? applyEvent(model, event, viewing.current)
              : model,
          view,
        );
        background.current.delete(result.processId);
        if (previous?.session)
          background.current.delete(previous.session.processId);
        update((s) => ({
          ...s,
          ...started,
          unread: !viewing.current && started.unread,
          error: started.error ?? (setup && !s.session ? s.error : null),
          workspace: result.workspace,
          operation: null,
          dialogs: started.dialogs.filter(
            (dialog) =>
              dialog.expiresAt === undefined || dialog.expiresAt > Date.now(),
          ),
        }));
        if (!setup && (!sessionId || discarded)) void refreshSessions(false);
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
      } finally {
        startupEvents.current = [];
      }
    },
    [background, refreshSessions, stashSession, update, viewing],
  );

  const openWorkspace = useCallback(
    async ({
      restore = false,
      checkout,
      folder,
      stackId,
    }: {
      restore?: boolean;
      checkout?: string;
      folder?: string;
      stackId?: string;
    }) => {
      if (!canChangeSession(current.current))
        return "Wait for the current action to finish.";
      update((s) => ({
        ...s,
        operation: restore ? "restore" : checkout ? "checkout" : "picker",
      }));
      try {
        const selection = await invoke<{
          workspace: Workspace;
          sessionId: string | null;
        } | null>("open_workspace", { restore, checkout, folder, stackId });
        if (!selection) {
          update((s) => ({ ...s, operation: null }));
          return null;
        }
        stashSession();
        update((s) => ({
          ...s,
          ...emptySession,
          operation: null,
          workspace: selection.workspace,

          checkouts: checkout ? s.checkouts : [],
          listing: false,
          listError: null,
          startError: null,
        }));
        if (selection.sessionId) void startSession(selection.sessionId);
        void refreshSessions(!checkout);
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
    [refreshSessions, startSession, stashSession, update],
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
      if (
        event.type === "extension_ui_request" &&
        event.method === "notify" &&
        event.message === "armetiq-session-title-changed"
      ) {
        void refreshSessions(false);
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
          startupEvents.current.push({ processId, event });
        return;
      }

      const next = applyEvent(
        view,
        event,
        viewing.current && s.session?.processId === processId,
      );
      updateSession(processId, () => next);
      if (
        s.session?.processId === processId &&
        s.operation === "summarize" &&
        ((event.type === "response" && event.command === "compact") ||
          !next.session?.connected)
      )
        update((state) => ({ ...state, operation: null }));
      if (view.run && event.type === "agent_settled")
        void refreshSessions(false);
      // Wait for Pi to settle, not just finish one assistant turn.
      if (
        !view.run ||
        next.run ||
        view.stopping ||
        next.error ||
        event.aborted === true ||
        claudeLimitReply(next.items)
      )
        return;
      const loop = view.run.loop;
      if (loop) {
        const result = settleLoop(loop, event);
        if (!result) return;
        if ("index" in result) void dispatchPrompt(next, result);
        else updateSession(processId, (s) => ({ ...s, ...result }));
      } else if (event.type === "agent_settled" || event.success === true) {
        void dispatchPrompt(next, "queue");
      }
    })
      .then((stopListening) => {
        if (!isCurrent()) stopListening();
        else {
          unlisten = stopListening;
          update((s) => ({ ...s, listener: "ready", listenerError: null }));
          if (!restoreAttempted.current) {
            restoreAttempted.current = true;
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
    dispatchPrompt,
    listenerAttempt,
    openWorkspace,
    refreshSessions,
    update,
    updateSession,
    viewing,
  ]);

  const readState = useCallback(() => current.current, []);
  const provider = usePiProvider(state, readState, update);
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
    try {
      await invoke("stop_run", target);
    } catch (error) {
      updateSession(target.processId, (view) =>
        view.run === stoppedRun && view.stopping ? failStop(view, error) : view,
      );
    }
  }

  const dismissDialog = useCallback(
    (dialog: PiDialog) => {
      update((s) => ({
        ...s,
        dialogs: s.dialogs.filter((request) => request !== dialog),
      }));
    },
    [update],
  );

  async function newSession(checkout?: string) {
    // An unused session is already a blank conversation, so reset it to the defaults.
    if (isBlankSession(current.current, checkout)) {
      await provider.loadModelSettings();
      document.getElementById("prompt")?.focus();
    } else await startSession(undefined, checkout);
  }

  async function answerDialog(dialog: PiDialog, answer: DialogAnswer) {
    const { session, dialogs } = current.current;
    if (!session || dialogs[0] !== dialog) return;
    const target = sessionTarget(session);
    await invoke("answer_pi_dialog", {
      ...target,
      requestId: dialog.id,
      ...answer,
    });
    updateSession(target.processId, (view) => ({
      ...view,
      dialogs: view.dialogs.filter((request) => request !== dialog),
    }));
  }

  return {
    state,
    retryListener,
    openWorkspace,
    ...worktreeActions(readState, update, refreshSessions),
    refreshSessions,
    startSession,
    newSession,
    summarize: () => summarizeSession(current.current, update),
    getSessionView,
    changeSessionHistory,
    archiveWorktreeSessions,
    startProviderSetup,
    sendPrompt,
    continueAfterLimit,
    steerPrompt,
    moveQueued,
    removeQueued,
    startQueueEdit,
    finishQueueEdit,
    startLoop,
    setLoopPlan,
    stopRun,
    answerDialog,
    dismissDialog,
    ...provider,
    setDraft: (draft: string) =>
      update((s) => (s.providerAuth ? s : { ...s, draft })),
    setDraftImages: (
      processId: string,
      change: (images: ChatImage[]) => ChatImage[],
    ) =>
      update((s) =>
        s.session?.processId === processId && !s.providerAuth
          ? { ...s, draftImages: change(s.draftImages) }
          : s,
      ),
    dismissNotice: () => update((s) => ({ ...s, notice: null })),
  };
}
