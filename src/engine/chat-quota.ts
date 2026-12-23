import type { UsageAccount } from "../models/provider-usage";
import { claudeLimitSummary } from "./claude-limit-reset";
import { record } from "./pi-events";
import type { ModelSettings, SessionView } from "./pi-workspace-state";

export const chatQuotaNotice = "armetiq-chat-quota:";
const maxWait = 30 * 24 * 60 * 60_000;

export type ChatQuota = {
  provider: string;
  model: string;
  timestamp: number;
  agentId: string | null;
  message: string;
  confirmed: boolean;
  resetsAt: number | null;
  auto: boolean;
  continuing: boolean;
  recoveryDisabled: boolean;
  speed: string;
  account: UsageAccount | null;
};

function replyIdentity(message: Record<string, unknown> | null | undefined) {
  const { provider, model, timestamp } = message ?? {};
  return typeof provider === "string" &&
    provider &&
    typeof model === "string" &&
    model &&
    typeof timestamp === "number" &&
    Number.isSafeInteger(timestamp) &&
    timestamp > 0
    ? { provider, model, timestamp }
    : null;
}

export function readChatQuota(
  message: Record<string, unknown> | null,
  text: string,
  agentId: string | null,
  continuing: boolean,
  speed = "default",
): ChatQuota | null {
  if (message?.role !== "assistant") return null;
  const identity = replyIdentity(message);
  const failure =
    message.stopReason === "error" && typeof message.errorMessage === "string"
      ? message.errorMessage
      : null;
  const legacy =
    message.provider === "claude-code" && claudeLimitSummary(failure ?? text);
  const reply =
    identity ??
    (legacy && typeof message.model === "string" && message.model
      ? { provider: "claude-code", model: message.model, timestamp: 0 }
      : null);
  if (!reply || (!failure && !legacy)) return null;
  const structured = failure ? record(message.armetiqQuota) : null;
  return {
    ...reply,
    agentId,
    message: legacy || failure || text,
    confirmed: Boolean(legacy || structured),
    resetsAt: futureReset(structured?.resetsAt, Date.now()),
    auto: false,
    continuing,
    recoveryDisabled: false,
    speed,
    account: null,
  };
}

function futureReset(at: unknown, now: number) {
  return typeof at === "number" &&
    Number.isSafeInteger(at) &&
    at > now &&
    at - now <= maxWait
    ? at
    : null;
}

export function confirmChatQuota(
  quota: ChatQuota,
  value: unknown,
  now = Date.now(),
): ChatQuota {
  const payload = record(value);
  const identity = replyIdentity(payload);
  if (
    !identity ||
    identity.provider !== quota.provider ||
    identity.model !== quota.model ||
    identity.timestamp !== quota.timestamp ||
    (typeof payload?.speed === "string" && payload.speed !== quota.speed) ||
    quota.recoveryDisabled
  )
    return quota;
  const resetsAt = futureReset(payload?.resetsAt, now);
  return {
    ...quota,
    confirmed: true,
    account:
      typeof payload?.sourceId === "string"
        ? {
            sourceId: payload.sourceId,
            provider: quota.provider,
            revision:
              typeof payload.revision === "string" ? payload.revision : null,
          }
        : null,
    resetsAt,
    auto: resetsAt !== null && !quota.continuing && payload?.auto === true,
  };
}

function sameQuotaSelection(quota: ChatQuota, settings: ModelSettings | null) {
  return (
    settings?.active?.provider === quota.provider &&
    settings.active.id === quota.model &&
    settings.activeAgentId === quota.agentId &&
    (settings.speed ?? "default") === quota.speed
  );
}

export function disableQuotaRecovery(quota: ChatQuota) {
  return quota.recoveryDisabled ? quota : { ...quota, recoveryDisabled: true };
}

export function invalidateChatQuota(quota: ChatQuota, settings: ModelSettings) {
  return sameQuotaSelection(quota, settings)
    ? quota
    : disableQuotaRecovery(quota);
}

function currentFailure(state: SessionView): ChatQuota | null {
  const quota = state.chatQuota;
  return quota &&
    !quota.recoveryDisabled &&
    !state.run &&
    !state.stopping &&
    !state.modelSettingsError &&
    sameQuotaSelection(quota, state.modelSettings)
    ? quota
    : null;
}

export function recoverableChatQuota(state: SessionView) {
  const failure = currentFailure(state);
  return failure?.confirmed ? failure : null;
}

export function networkErrorMessage(error: string) {
  if (
    /\b(?:ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|connection timed out|request timed out)\b/i.test(
      error,
    )
  )
    return "The connection timed out. Check your connection and try again.";
  if (
    /\b(?:ECONNRESET|EPIPE|UND_ERR_SOCKET|socket hang up|socket connection was closed unexpectedly)\b/i.test(
      error,
    )
  )
    return "The connection closed before the reply finished.";
  if (
    /\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|fetch failed|failed to fetch|network error)\b/i.test(
      error,
    )
  )
    return "Couldn’t reach the provider. Check your connection and try again.";
  return null;
}

export function retryableNetworkReply(state: SessionView) {
  const failure = currentFailure(state);
  return failure &&
    !failure.confirmed &&
    failure.message === state.error &&
    networkErrorMessage(failure.message)
    ? failure
    : null;
}

/** Old transcripts can show the interruption, but cannot schedule a retry. */
export function readHistoricalChatQuota(messages: unknown[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = record(messages[i]);
    if (message?.role === "user") return null;
    if (message?.role !== "assistant") continue;
    const content = message.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .map((part: unknown) => record(part)?.text)
              .filter((part) => typeof part === "string")
              .join("\n")
          : "";
    const quota = readChatQuota(message, text, null, true);
    return quota?.confirmed ? quota : null;
  }
  return null;
}
