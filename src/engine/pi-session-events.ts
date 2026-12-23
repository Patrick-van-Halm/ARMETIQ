import {
  chatQuotaNotice,
  confirmChatQuota,
  disableQuotaRecovery,
  readChatQuota,
  readHistoricalChatQuota,
} from "./chat-quota";
import { applyCompactionEvent, readTokenCount } from "./pi-compaction";
import {
  chatMessage,
  errorText,
  readAssistantAuthor,
  readDialog,
  readMessage,
  record,
  streamText,
} from "./pi-events";
import { readHistory } from "./pi-session-history";
import {
  findToolActivity,
  interruptTool,
  updateToolActivity,
} from "./pi-tool-activity";
import {
  type ProviderAuthStep,
  recoverPrompt,
  type SessionView,
} from "./pi-workspace-state";
import {
  applyStackCheckpoint,
  applyStackReport,
  applyStackToolResult,
  restoreStackExecution,
} from "./stack-execution";
import { applyRecall, combineSteers, steerParts } from "./steer-recall";
import {
  applySubagentNotice,
  interruptWorkers,
  readSubagentReport,
  subagentNotice,
} from "./subagent-events";

function finishRun(state: SessionView): SessionView {
  const text = streamText(state.blocks);
  const now = Date.now();
  const items = state.items.map((item) =>
    item.kind === "tool" ? interruptTool(item, now) : item,
  );
  if (text) items.push(chatMessage("assistant", text, state.liveAuthor));
  return {
    ...state,
    items,
    lastMessageAt: text ? Date.now() : state.lastMessageAt,
    blocks: {},
    liveAuthor: null,
    run: null,
    autoCompaction:
      state.autoCompaction === "running" ? "cancelled" : state.autoCompaction,
    agentStarted: false,
    stopping: false,
    replyError: null,
    dialogs: [],
    subagents: state.subagents.filter(
      ({ repo, status }) =>
        repo || status === "Running" || status === "Waiting",
    ),
  };
}

/** Undelivered steers go back to the front of the queue so nothing is lost; Send now merges them. */
function returnSteers(state: SessionView): SessionView {
  const [first] = state.steered;
  if (!first) return state;
  const steers = state.sendNow
    ? [combineSteers(state.steered, first.id)]
    : state.steered.flatMap(steerParts);
  return { ...state, steered: [], queue: [...steers, ...state.queue] };
}

/** Pi delivers steers in order; prefer an exact text match in case an extension reorders. */
function takeSteer(
  steered: SessionView["steered"],
  text: string,
): SessionView["steered"] {
  const match = steered.findIndex((item) => item.text.trim() === text.trim());
  const index = match === -1 ? 0 : match;
  return steered.filter((_, i) => i !== index);
}

export function failPrompt(state: SessionView, detail: unknown): SessionView {
  return {
    ...finishRun(state),
    ...recoverPrompt(state),
    chatQuota: null,
    error: `Could not send prompt: ${errorText(detail, "The prompt wasn’t accepted.")}`,
  };
}

export function failSteer(state: SessionView, detail: unknown): SessionView {
  return {
    ...state,
    steeringId: null,
    queue: state.queue.flatMap((item) =>
      item.id === state.steeringId ? steerParts(item) : [item],
    ),
    error: `Could not steer: ${errorText(detail, "The message is still queued.")}`,
  };
}

export function failStop(state: SessionView, detail: unknown): SessionView {
  return {
    ...state,
    stopping: false,
    sendNow: false,
    error: `Could not stop run: ${errorText(detail, "Try stopping the run again.")}`,
  };
}

export function finishProviderAuth(
  state: SessionView,
  message: string,
  urgent: boolean,
): SessionView {
  return {
    ...state,
    providerAuth: null,
    dialogs: [],
    notice: { message, urgent, signIn: true },
  };
}

export type PiEvent = { processId: string; event: Record<string, unknown> };

export function sessionTarget(session: NonNullable<SessionView["session"]>) {
  return { sessionId: session.id, processId: session.processId };
}

export function applyEvent(
  state: SessionView,
  event: PiEvent["event"],
  viewing: boolean,
): SessionView {
  if (
    event.type === "host_history" &&
    state.session?.connected &&
    Array.isArray(event.messages)
  ) {
    return event.messages.length
      ? {
          ...state,
          historyParts: [...(state.historyParts ?? []), event.messages],
        }
      : { ...state, historyParts: [], blocks: {}, liveAuthor: null };
  }
  if (event.type === "host_ready" && state.session?.connected) {
    const messages = Array.isArray(event.messages)
      ? event.messages
      : state.historyParts?.flat();
    const items = messages ? readHistory(messages) : state.items;
    return {
      ...state,
      historyParts: null,
      session: state.session.ready
        ? state.session
        : { ...state.session, ready: true },
      items,
      chatQuota:
        messages && !state.run && event.busy !== true
          ? readHistoricalChatQuota(messages)
          : state.chatQuota,
      subagents: messages
        ? restoreStackExecution(messages, items, state.subagents)
        : state.subagents,
      run:
        event.busy === true && !state.run
          ? { prompt: "", firstItem: items.length }
          : state.run,
      providerAuth:
        event.authenticating === true && !state.providerAuth
          ? { attempt: Symbol(), message: "Provider sign-in in progress…" }
          : state.providerAuth,
    };
  }
  if (event.type === "host_token_usage" && state.session?.connected) {
    const sessionTokens = readTokenCount(event.tokens);
    // Pi reports null until it has fresh usage after compaction.
    const contextTokens =
      readTokenCount(event.contextTokens) ?? state.contextTokens;
    return sessionTokens === state.sessionTokens &&
      contextTokens === state.contextTokens
      ? state
      : { ...state, sessionTokens, contextTokens };
  }
  if (event.type === "host_engine_restarted" && state.session?.connected) {
    return {
      ...state,
      compacting: false,
      afterCompact: null,
      modelSettings: null,
      modelSettingsError: null,
      chatQuota: null,
      subagents: interruptWorkers(state.subagents),
    };
  }
  if (event.type === "host_error" || event.type === "host_exit") {
    if (!state.session?.connected) return state;
    const recovered = recoverPrompt(state);
    const finished = finishRun(state);
    return {
      ...finished,
      compacting: false,
      afterCompact: null,
      chatQuota: null,
      subagents: interruptWorkers(finished.subagents),
      historyParts: null,
      sessionTokens: null,
      contextTokens: null,
      session: {
        ...state.session,
        connected: false,
        idleDisconnect:
          !state.run &&
          !state.compacting &&
          !state.stopping &&
          !state.providerAuth &&
          !state.dialogs.length,
      },
      steeringId: null,
      steered: [],
      recall: null,
      sendNow: false,
      modelSettings: null,
      modelSettingsError: null,
      providerAuth: null,
      notice: state.providerAuth
        ? { message: "Provider sign-in interrupted.", urgent: false }
        : state.notice,
      ...recovered,
      queue: [...state.steered.flatMap(steerParts), ...recovered.queue],
      error: errorText(
        event.message,
        "The Pi engine disconnected. Reopen the session to continue.",
      ),
    };
  }

  if (
    event.type === "host_auth_progress" &&
    state.providerAuth &&
    typeof event.message === "string"
  ) {
    return {
      ...state,
      providerAuth: {
        ...state.providerAuth,
        message: errorText(event.message, state.providerAuth.message),
        url:
          typeof event.url === "string" && event.url.trim()
            ? event.url
            : state.providerAuth.url,
        code:
          typeof event.code === "string" && event.code.trim()
            ? event.code
            : state.providerAuth.code,
      },
    };
  }
  if (
    event.type === "host_auth_step" &&
    state.providerAuth &&
    typeof event.message === "string" &&
    Array.isArray(event.path)
  ) {
    const path = event.path.flatMap((value): ProviderAuthStep[] => {
      const entry = record(value);
      return (entry?.stage === "provider" || entry?.stage === "method") &&
        typeof entry.label === "string"
        ? [{ stage: entry.stage, label: entry.label }]
        : [];
    });
    return {
      ...state,
      dialogs: [],
      providerAuth: {
        attempt: state.providerAuth.attempt,
        message: event.message,
        path,
        ...(state.providerAuth.cancelling ? { cancelling: true } : {}),
      },
    };
  }
  if (
    event.type === "host_auth_done" &&
    state.providerAuth &&
    typeof event.success === "boolean"
  ) {
    const message = event.success
      ? "Provider connected."
      : state.providerAuth.cancelling
        ? "Provider sign-in cancelled."
        : "Provider sign-in did not complete.";
    // Invalidate settings so the existing refresh runs against the same session.
    return {
      ...finishProviderAuth(
        state,
        errorText(event.message, message),
        !event.success && !state.providerAuth.cancelling,
      ),
      modelSettings: null,
      modelSettingsError: null,
      chatQuota:
        event.success && state.chatQuota
          ? disableQuotaRecovery(state.chatQuota)
          : state.chatQuota,
    };
  }

  if (event.type === "extension_ui_request") {
    if (!state.session?.connected) return state;
    if (
      event.method === "notify" &&
      typeof event.message === "string" &&
      event.message.startsWith(chatQuotaNotice)
    ) {
      if (!state.chatQuota || state.stopping) return state;
      try {
        const payload: unknown = JSON.parse(
          event.message.slice(chatQuotaNotice.length),
        );
        const chatQuota = confirmChatQuota(state.chatQuota, payload);
        return chatQuota === state.chatQuota ? state : { ...state, chatQuota };
      } catch {
        return state;
      }
    }
    if (
      event.method === "notify" &&
      typeof event.message === "string" &&
      event.message.startsWith(subagentNotice)
    )
      return {
        ...state,
        subagents: applySubagentNotice(state.subagents, event.message),
      };
    if (
      event.method === "notify" &&
      typeof event.message === "string" &&
      event.message
    ) {
      return {
        ...state,
        notice: {
          message: event.message,
          urgent:
            event.notifyType === "error" || event.notifyType === "warning",
        },
      };
    }
    const dialog = readDialog(event);
    return dialog && !state.dialogs.some((request) => request.id === dialog.id)
      ? { ...state, dialogs: [...state.dialogs, dialog] }
      : state;
  }

  const compacted = applyCompactionEvent(state, event);
  if (compacted) return compacted;

  if (event.type === "agent_start" && state.session?.connected) {
    return {
      ...state,
      agentStarted: true,
      chatQuota: null,
      run: state.run ?? { prompt: "", firstItem: state.items.length },
    };
  }
  if (
    event.type === "response" &&
    event.command === "steer" &&
    state.steeringId !== null &&
    event.id === state.steeringId
  ) {
    if (event.success !== true) return failSteer(state, event.error);
    const item = state.queue.find(({ id }) => id === state.steeringId);
    // An extension handler consumed it, so Pi will never deliver it to the model.
    const handled = record(event.data)?.disposition === "handled";
    if (handled && item?.images.length)
      return failSteer(
        state,
        "The screenshot wasn’t sent. The message is still queued.",
      );
    return {
      ...state,
      steeringId: null,
      queue: state.queue.filter(({ id }) => id !== state.steeringId),
      steered: item && !handled ? [...state.steered, item] : state.steered,
    };
  }
  const recalled = applyRecall(state, event);
  if (recalled) return recalled;
  // Reports reach Pi as boundary entries, or as custom messages when sent between runs.
  const report =
    event.type === "entry_appended"
      ? readSubagentReport(event.entry)
      : event.type === "message_end" && record(event.message)?.role === "custom"
        ? readSubagentReport(event.message)
        : undefined;
  if (report && state.session?.connected) {
    if (state.items.some(({ id }) => id === report.id)) return state;
    return {
      ...state,
      items: [...state.items, report],
      subagents: applyStackReport(state.subagents, report),
    };
  }
  if (event.type === "entry_appended" && state.session?.connected) {
    const subagents = applyStackCheckpoint(state.subagents, event.entry, false);
    if (subagents !== state.subagents) return { ...state, subagents };
  }
  if (!state.run) return state;
  const settings = state.modelSettings;
  const fallbackAuthor =
    state.liveAuthor ??
    (settings?.active
      ? {
          provider: settings.active.provider,
          model: settings.active.id,
          effort: settings.effort,
        }
      : null);
  switch (event.type) {
    case "message_update": {
      const update = record(event.assistantMessageEvent);
      if (
        update?.type !== "text_delta" ||
        typeof update.delta !== "string" ||
        !update.delta
      )
        return state;
      const index =
        typeof update.contentIndex === "number" &&
        Number.isSafeInteger(update.contentIndex) &&
        update.contentIndex >= 0
          ? update.contentIndex
          : 0;
      return {
        ...state,
        liveAuthor: readAssistantAuthor(
          update.partial ?? event.message,
          fallbackAuthor,
        ),
        blocks: {
          ...state.blocks,
          [index]: (state.blocks[index] ?? "") + update.delta,
        },
      };
    }
    case "message_end": {
      const message = record(event.message);
      const entry = readMessage(
        message,
        fallbackAuthor,
        streamText(state.blocks),
      );
      const timestamp = message?.timestamp;
      const lastMessageAt =
        typeof timestamp === "number" && timestamp > 0 && timestamp <= 8.64e15
          ? timestamp
          : Date.now();
      if (message?.role === "user") {
        if (!entry) return state;
        const steered = state.steered.length > 0;
        return {
          ...state,
          items: [...state.items, steered ? { ...entry, steered } : entry],
          chatQuota: null,
          steered: steered
            ? takeSteer(state.steered, entry.text)
            : state.steered,
          lastMessageAt,
          lastUserMessageAt: Math.max(state.lastUserMessageAt, lastMessageAt),
        };
      }
      if (message?.role !== "assistant") return state;
      const text = entry?.text;
      return {
        ...state,
        blocks: {},
        liveAuthor: null,
        lastMessageAt: text ? lastMessageAt : state.lastMessageAt,
        unread: state.unread || (!viewing && Boolean(text?.trim())),
        items: entry ? [...state.items, entry] : state.items,
        chatQuota: readChatQuota(
          message,
          text ?? "",
          settings?.activeAgentId ?? null,
          state.run.continuingQuota === true,
          settings?.speed,
        ),
        replyError:
          message.stopReason === "error"
            ? errorText(
                message.errorMessage,
                "Could not complete the reply. Check your provider setup and try again.",
              )
            : null,
      };
    }
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end": {
      const items = updateToolActivity(state.items, event, Date.now());
      if (items === state.items) return state;
      const item =
        event.type === "tool_execution_end" &&
        typeof event.toolCallId === "string"
          ? findToolActivity(items, event.toolCallId)
          : undefined;
      return {
        ...state,
        items,
        subagents: item
          ? applyStackToolResult(state.subagents, item)
          : state.subagents,
      };
    }
    case "response":
      if (event.success === false) {
        if (event.command === "prompt") return failPrompt(state, event.error);
        if (event.command === "abort" && state.stopping)
          return failStop(state, event.error);
      }
      // Extensions can consume a prompt without starting an agent run.
      if (
        event.success === true &&
        event.command === "prompt" &&
        record(event.data)?.disposition === "handled" &&
        !state.agentStarted
      ) {
        return state.run.images?.length
          ? failPrompt(
              state,
              "The screenshot wasn’t sent. Try a regular chat message.",
            )
          : { ...state, run: null, stopping: false };
      }
      return state;
    case "agent_settled":
      return {
        ...finishRun(returnSteers(state)),
        sendNow: false,
        unread:
          state.unread ||
          (!viewing && Boolean(streamText(state.blocks).trim())),
        error: event.aborted === true ? null : state.replyError,
        chatQuota:
          event.aborted === true || state.stopping ? null : state.chatQuota,
        notice:
          state.run.loop && (event.aborted === true || state.run.loop.cancelled)
            ? { message: "Loop stopped.", urgent: false, loop: true }
            : event.aborted === true && !state.sendNow
              ? { message: "Run cancelled.", urgent: false }
              : state.notice,
      };
    default:
      return state;
  }
}
