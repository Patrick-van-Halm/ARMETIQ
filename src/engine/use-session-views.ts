import { invoke } from "@tauri-apps/api/core";
import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  firstLoopStep,
  type LoopPlan,
  type LoopStep,
} from "./iterative-prompt";
import { rememberRemoteCheckouts } from "./other-workspace-sessions";
import { type CheckoutSessions, errorText, type Workspace } from "./pi-events";
import { failPrompt, failSteer, sessionTarget } from "./pi-session-events";
import {
  canChangeSession,
  canCompose,
  claudeLimit,
  emptySession,
  type Model,
  type SessionView,
  sessionView,
} from "./pi-workspace-state";
import {
  forgetTraceQueued,
  markTracePrompt,
  markTraceQueued,
  markTraceSteer,
  recordTraceEvent,
  syncTraceQueue,
} from "./run-trace";
import { steerParts } from "./steer-recall";

const recallId = () => `armetiq-recall-${crypto.randomUUID()}`;

const imageModelError =
  "Choose a model that supports images or remove the screenshot.";

import { clearRecovery, trackRecovery } from "../desktop/activity";
import {
  flushComposer,
  rememberedSessions,
  saveComposer,
} from "./composer-recovery";

export function useSessionViews(
  current: RefObject<Model>,
  update: (reduce: (state: Model) => Model) => void,
  conversationVisible: boolean,
) {
  const background = useRef(new Map<string, SessionView>());
  const viewing = useRef(false);
  const listRequest = useRef(0);
  const [savedSessions] = useState(rememberedSessions);
  const lastSessions = useRef(savedSessions);
  const checkoutLists = useRef(new Map<string, CheckoutSessions[]>());
  /** Workspace each stashed process belongs to, keyed by process ID. */
  const sessionWorkspaces = useRef(new Map<string, Workspace>());

  const refreshSessions = useCallback(
    async (showLoading = true) => {
      const { workspace, listener } = current.current;
      if (!workspace || listener !== "ready") return;
      const request = ++listRequest.current;
      if (showLoading)
        update((s) => ({ ...s, listing: true, listError: null }));
      try {
        const checkouts = await invoke<CheckoutSessions[]>("list_sessions", {
          workspaceRoot: workspace.root,
        });
        if (
          request !== listRequest.current ||
          current.current.workspace?.mainRoot !== workspace.mainRoot
        )
          return;
        checkoutLists.current.set(workspace.mainRoot, checkouts);
        rememberRemoteCheckouts(workspace, checkouts);
        update((s) => ({ ...s, listing: false, listError: null, checkouts }));
      } catch (error) {
        if (
          request !== listRequest.current ||
          current.current.workspace?.mainRoot !== workspace.mainRoot
        )
          return;
        update((s) => ({
          ...s,
          listing: false,
          listError: errorText(error, "Could not load sessions."),
        }));
      }
    },
    [current, update],
  );

  useLayoutEffect(() => {
    const syncFocus = () => {
      viewing.current =
        conversationVisible &&
        document.visibilityState === "visible" &&
        document.hasFocus();
      if (viewing.current && current.current.unread)
        update((state) => ({ ...state, unread: false }));
    };
    const blur = () => {
      viewing.current = false;
    };
    syncFocus();
    window.addEventListener("focus", syncFocus);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", syncFocus);
    return () => {
      window.removeEventListener("focus", syncFocus);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", syncFocus);
    };
  }, [conversationVisible, current, update]);

  const updateSession = useCallback(
    (processId: string, reduce: (view: SessionView) => SessionView) => {
      if (current.current.session?.processId === processId) {
        update((state) => {
          const view = reduce(state);
          return view === state ? state : { ...state, ...view };
        });
      } else {
        const previous = background.current.get(processId);
        if (!previous) return;
        const view = reduce(previous);
        const workspace = sessionWorkspaces.current.get(processId);
        if (workspace) {
          saveComposer(previous, view);
          trackRecovery(workspace, previous, view);
        }
        background.current.set(processId, view);
        if (
          previous.lastUserMessageAt !== view.lastUserMessageAt ||
          previous.unread !== view.unread ||
          previous.dialogs !== view.dialogs ||
          previous.run !== view.run
        )
          update((state) => ({ ...state }));
      }
    },
    [current, update],
  );

  const dispatchPrompt = useCallback(
    async (
      view: SessionView,
      source: "queue" | "draft" | "continue" | LoopStep,
    ): Promise<boolean> => {
      const queued = source === "queue" ? view.queue[0] : undefined;
      // Don't send a follow-up from under the user while they edit it.
      if (queued && view.queueEdit?.id === queued.id && view.session) {
        updateSession(view.session.processId, (s) =>
          s.queueEdit?.id === queued.id
            ? { ...s, queueEdit: { id: queued.id, held: true } }
            : s,
        );
        return false;
      }
      const loop = typeof source === "object" ? source : undefined;
      const validation =
        loop !== undefined && loop.index === loop.prompts.length;
      const message = loop
        ? validation
          ? loop.question
          : loop.prompts[loop.index]
        : source === "continue"
          ? "Continue where you left off."
          : source === "queue"
            ? queued?.text
            : view.draft;
      if (
        !view.session?.connected ||
        !view.session.ready ||
        view.run ||
        view.steeringId ||
        view.dialogs.length ||
        !message?.trim()
      )
        return false;
      const target = sessionTarget(view.session);
      const images =
        source === "draft" ? view.draftImages : (queued?.images ?? []);
      if (images.length && !view.modelSettings?.supportsImages) {
        updateSession(target.processId, (s) => ({
          ...s,
          error: imageModelError,
        }));
        return false;
      }
      const run = {
        prompt: message,
        images,
        firstItem: view.items.length,
        ...(queued ? { queuedId: queued.id } : {}),
        ...(loop ? { loop } : {}),
      };
      updateSession(target.processId, (s) => ({
        ...s,
        run,
        draft: source === "draft" ? "" : s.draft,
        draftImages: source === "draft" ? [] : s.draftImages,
        queue: queued ? s.queue.slice(1) : s.queue,
        error: null,
        notice: null,
        autoCompaction: source === "queue" ? s.autoCompaction : null,
        startError: null,
      }));
      markTracePrompt(target.sessionId, {
        source:
          typeof source === "string"
            ? source
            : validation
              ? "loopCheck"
              : "loop",
        queuedId: queued?.id,
        images: images.length,
        chars: message.length,
      });
      try {
        await invoke("send_prompt", {
          ...target,
          message,
          images,
          validation: validation ? (loop.retry ? "retry" : "check") : null,
          allowDayMention: source === "draft",
        });
        return true;
      } catch (error) {
        updateSession(target.processId, (s) => {
          if (s.run !== run) return s;
          recordTraceEvent(target.sessionId, {
            type: "response",
            command: "prompt",
            success: false,
          });
          const next = failPrompt(s, error);
          syncTraceQueue(s, next);
          return next;
        });
        return false;
      }
    },
    [updateSession],
  );

  function startLoop() {
    const view = current.current;
    if (!canCompose(view) || view.run || view.steeringId) return false;
    const first = firstLoopStep(view.loopPlan);
    if (!first) return false;
    void dispatchPrompt(view, first);
    return true;
  }

  function sendPrompt(fromQueue = false) {
    const s = current.current;
    if (!canCompose(s) || s.run?.loop) return;
    if (!s.run) {
      void dispatchPrompt(s, fromQueue ? "queue" : "draft");
    } else if (!fromQueue && s.draft.trim() && !s.stopping) {
      if (s.draftImages.length && !s.modelSettings?.supportsImages) return;
      const item = {
        id: crypto.randomUUID(),
        text: s.draft,
        images: s.draftImages,
      };
      update((view) => ({
        ...view,
        draft: "",
        draftImages: [],
        queue: [...view.queue, item],
        // Queuing counts as a send for the session list order.
        lastUserMessageAt: Date.now(),
      }));
      markTraceQueued(item.id);
    }
  }

  function continueAfterLimit() {
    const s = current.current;
    if (canCompose(s) && claudeLimit(s)) void dispatchPrompt(s, "continue");
  }

  async function steerPrompt(id: string) {
    const s = current.current;
    const item = s.queue.find((entry) => entry.id === id);
    if (
      !s.session ||
      !s.agentStarted ||
      s.run?.loop ||
      !canCompose(s) ||
      s.stopping ||
      s.steeringId ||
      s.recall ||
      s.sendNow ||
      !item
    )
      return;
    if (item.images.length && !s.modelSettings?.supportsImages) {
      update((view) => ({ ...view, error: imageModelError }));
      return;
    }
    // Pending steers are pulled back first so everything reaches the model as one message.
    const recall = s.steered.length ? { id: recallId() } : null;
    update((view) => ({
      ...view,
      steeringId: id,
      recall,
      error: null,
      lastUserMessageAt: Date.now(),
    }));
    if (recall) await recallSteers(current.current, recall);
    else await sendSteer(current.current);
  }

  /** Sends the queued item named by `steeringId` as a steer. */
  const sendSteer = useCallback(
    async (view: SessionView) => {
      const item = view.queue.find(({ id }) => id === view.steeringId);
      if (!view.session || !item) return;
      const target = sessionTarget(view.session);
      markTraceSteer(target.sessionId, {
        source: "steer",
        queuedId: item.id,
        images: item.images.length,
        chars: item.text.length,
      });
      try {
        await invoke("send_prompt", {
          ...target,
          message: item.text,
          images: item.images,
          steerId: item.id,
        });
      } catch (error) {
        recordTraceEvent(target.sessionId, {
          type: "response",
          command: "steer",
          success: false,
        });
        updateSession(target.processId, (s) => {
          if (s.steeringId !== item.id) return s;
          const next = failSteer(s, error);
          syncTraceQueue(s, next);
          return next;
        });
      }
    },
    [updateSession],
  );

  async function recallSteers(
    view: SessionView,
    recall: NonNullable<SessionView["recall"]>,
  ) {
    if (!view.session) return;
    const target = sessionTarget(view.session);
    try {
      await invoke("recall_steers", { ...target, requestId: recall.id });
    } catch (error) {
      let failed: SessionView | undefined;
      updateSession(target.processId, (s) => {
        if (s.recall?.id !== recall.id) return s;
        failed = {
          ...s,
          recall: null,
          error: recall.edit
            ? `Could not edit the steer: ${errorText(error, "It’s still queued.")}`
            : s.error,
        };
        return failed;
      });
      // Pi still holds the earlier steers, so send the new one on its own.
      if (failed && !recall.edit) await sendSteer(failed);
    }
  }

  /** Takes a pending steer back out of Pi and reopens it for editing in the queue. */
  function editSteer(id: string) {
    const s = current.current;
    if (
      !s.steered.some((item) =>
        steerParts(item).some((part) => part.id === id),
      ) ||
      s.recall ||
      s.steeringId ||
      s.sendNow ||
      s.stopping ||
      s.queueEdit
    )
      return;
    const recall = { id: recallId(), edit: id };
    update((view) => ({ ...view, recall, error: null }));
    void recallSteers(current.current, recall);
  }

  function moveQueued(id: string, to: number) {
    update((s) => {
      const index = s.queue.findIndex((item) => item.id === id);
      if (index === -1 || to === index || to < 0 || to >= s.queue.length)
        return s;
      const queue = s.queue.slice();
      queue.splice(to, 0, ...queue.splice(index, 1));
      return { ...s, queue };
    });
  }

  function removeQueued(id: string) {
    if (current.current.steeringId === id) return;
    forgetTraceQueued(id);
    update((s) => ({
      ...s,
      queue: s.queue.filter((item) => item.id !== id),
      queueEdit: s.queueEdit?.id === id ? null : s.queueEdit,
    }));
  }

  function startQueueEdit(id: string) {
    update((s) =>
      s.steeringId === id || !s.queue.some((item) => item.id === id)
        ? s
        : { ...s, queueEdit: { id, held: false } },
    );
  }

  /** Saves the edited text, or cancels with `null`, then sends it if a run was waiting. */
  function finishQueueEdit(text: string | null) {
    const edit = current.current.queueEdit;
    if (!edit) return;
    update((s) => ({
      ...s,
      queueEdit: null,
      queue: text?.trim()
        ? s.queue.map((item) =>
            item.id === edit.id ? { ...item, text } : item,
          )
        : s.queue,
    }));
    if (edit.held) void dispatchPrompt(current.current, "queue");
  }

  const stashSession = useCallback(() => {
    const state = current.current;
    if (state.session && !state.session.setup) {
      if (state.workspace) {
        lastSessions.current.set(state.workspace.root, [
          state.session.id,
          state.session.processId,
        ]);
        sessionWorkspaces.current.set(state.session.processId, state.workspace);
      }
      background.current.set(state.session.processId, {
        ...sessionView(state),
        session: { ...state.session, resumed: true },
      });
    }
  }, [current]);

  function getSessionView(id: string): SessionView | undefined {
    const state = current.current;
    if (state.session?.id === id && !state.session.setup) return state;
    for (const view of background.current.values())
      if (view.session?.id === id) return view;
    return undefined;
  }

  async function changeSessionsHistory(
    checkout: string,
    sessionIds: string[],
    action: "archive" | "restore" | "delete",
  ) {
    const state = current.current;
    if (
      !canChangeSession(state) ||
      sessionIds.some((id) => {
        const view = getSessionView(id);
        return (
          view?.run ||
          view?.dialogs.length ||
          (view?.session?.connected && !view.session.ready)
        );
      })
    )
      return "Wait for the session to finish working and try again.";

    update((s) => ({ ...s, operation: "session-history" }));
    let changed = 0;
    try {
      for (const sessionId of sessionIds) {
        const view = getSessionView(sessionId);
        await flushComposer(sessionId);
        await invoke("change_session_history", { checkout, sessionId, action });
        if (action === "delete") clearRecovery(sessionId);
        changed++;
        if (action !== "restore") {
          if (
            state.workspace?.root === checkout &&
            state.session?.id === sessionId
          ) {
            if (action === "archive") stashSession();
            update((s) => ({ ...s, ...emptySession, startError: null }));
          }
          if (action === "delete" && view?.session)
            background.current.delete(view.session.processId);
        }
        update((s) => ({
          ...s,
          checkouts: s.checkouts.map((item) =>
            item.root !== checkout
              ? item
              : {
                  ...item,
                  sessions: item.sessions.flatMap((summary) =>
                    summary.id !== sessionId
                      ? [summary]
                      : action === "delete"
                        ? []
                        : [{ ...summary, archived: action === "archive" }],
                  ),
                },
          ),
        }));
      }
      return null;
    } catch (error) {
      const message = errorText(error, `Could not ${action} the session.`);
      return action === "archive" && changed > 0
        ? `Archived ${changed} of ${sessionIds.length} sessions. ${message}`
        : message;
    } finally {
      await refreshSessions(false);
      update((s) => ({ ...s, operation: null }));
    }
  }

  function changeSessionHistory(
    checkout: string,
    sessionId: string,
    action: "archive" | "restore" | "delete",
  ) {
    return changeSessionsHistory(checkout, [sessionId], action);
  }

  function archiveWorktreeSessions(checkout: string, sessionIds: string[]) {
    return changeSessionsHistory(checkout, sessionIds, "archive");
  }

  return {
    background,
    lastSessions,
    checkoutLists,
    sessionWorkspaces,
    viewing,
    updateSession,
    dispatchPrompt,
    startLoop,
    setLoopPlan: (loopPlan: LoopPlan) => update((s) => ({ ...s, loopPlan })),
    sendPrompt,
    continueAfterLimit,
    steerPrompt,
    sendSteer,
    editSteer,
    moveQueued,
    removeQueued,
    startQueueEdit,
    finishQueueEdit,
    stashSession,
    getSessionView,
    changeSessionHistory,
    archiveWorktreeSessions,
    refreshSessions,
  };
}
