import { setTimeout as delay } from "node:timers/promises";
import { quotaEvidence } from "./provider-usage.js";
import { readJson, record } from "./subagent-runtime.js";
import { usageScope } from "./usage-sources.js";

const maximumWait = 30 * 24 * 60 * 60_000;

export function observeQuotaAttempt(attempt, event) {
  if (!attempt) return;
  if (event.type === "tool_execution_start" || event.type === "ui_prompt_start" || event.type === "extension_ui_request" && event.method !== "notify") attempt.started = true;
  const { message } = event;
  if (event.type === "message_update" && event.assistantMessageEvent?.delta) attempt.started = true;
  if (event.type !== "message_end") return;
  if (message?.role === "toolResult") attempt.started = true;
  if (message?.role !== "assistant") return;
  if (message.content?.some((part) => part.type === "toolCall" || part.text?.trim() || part.thinking?.trim())) attempt.started = true;
  attempt.failure = message.stopReason === "error" ? message : undefined;
}

const future = (at, now) => Number.isSafeInteger(at) && at > now && at - now <= maximumWait;
const words = (value) => value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(" ");

function windowScope(window, evidence) {
  if ("scope" in window) return window.scope;
  // Old worker cache entries predate structured scopes and periodSeconds.
  const [label, qualifier] = window.label?.split?.(" · ") ?? [];
  if (!qualifier) return null;
  return usageScope("model", evidence.approximateModelScope ? qualifier : label);
}

function matchingReset(rows, model, evidence, { accountWindows, unique }, now) {
  const identities = [words(model.id), words(model.name ?? model.id)];
  const candidates = rows.flatMap((window) => {
    if (!window || !Number.isFinite(window.usedPercent) || window.usedPercent < 100 || !future(window.resetsAt, now)) return [];
    if (evidence.minutes !== undefined &&
      Math.abs(Math.round((window.resetsAt - now) / 60_000) - Number(evidence.minutes)) > 2) return [];
    if (evidence.period && window.periodSeconds !== evidence.period) {
      if ("periodSeconds" in window) return [];
      const periodLabel = evidence.period === 604_800 ? /^weekly(?: limit)?$/i : new RegExp(`^${evidence.period / 3_600}-hour(?: limit)?$`, "i");
      if (!periodLabel.test(window.label?.split?.(" · ")[0] ?? "")) return [];
    }
    const scope = windowScope(window, evidence);
    if (!scope) return accountWindows ? [window.resetsAt] : [];
    if (scope.kind !== "model" || typeof scope.id !== "string") return [];
    const key = words(scope.id);
    const matches = key && identities.some((identity) => evidence.approximateModelScope ? ` ${identity} `.includes(` ${key} `) : identity === key);
    return matches ? [window.resetsAt] : [];
  });
  const distinct = new Set(candidates);
  if (unique && distinct.size !== 1) return;
  return candidates.length ? Math.max(...candidates) : undefined;
}

// A remote path may be an uploaded Windows snapshot from a different provider account.
// Codex's old cache can't distinguish unnamed extra limits from account windows.
async function cachedReset(model, speed, evidence, now) {
  if (speed && speed !== "default" || process.env.ARMETIQ_REMOTE_AGENTS) return;
  const cache = await readJson(process.env.ARMETIQ_USAGE_FILE);
  const reading = cache?.[model.provider];
  const age = now - reading?.updatedAt;
  if (reading?.provider !== model.provider || !(age >= 0 && age <= 60_000) || !Array.isArray(reading.windows)) return;
  return matchingReset(reading.windows, model, evidence, { accountWindows: Boolean(evidence.period) }, now);
}

async function probeAccount(model, ctx, evidence, chat, expectedAccount) {
  try {
    const windows = await evidence.probeAccount(ctx.modelRegistry, model, ctx.signal, expectedAccount);
    return matchingReset(windows, model, evidence, { accountWindows: true, unique: chat }, Date.now());
  } catch {
    // No confirmation from the account API: leave recovery off rather than infer a quota from a 429.
    return undefined;
  }
}

async function quotaFailure(attempt, model, speed, ctx, canRefresh, chat = false) {
  const failure = attempt?.failure;
  const evidence = quotaEvidence(model, failure);
  if (!evidence) return;
  const now = Date.now();
  let resetsAt = future(evidence.resetsAt, now) ? evidence.resetsAt : undefined;
  // A chat must not recover based on a cache from a prior sign-in. Workers keep their
  // existing cache-backed fallback policy for scoped provider limits.
  if (!resetsAt && !chat && (evidence.period || evidence.probeAccount)) {
    resetsAt = await cachedReset(model, speed, evidence, now);
  }
  if (!resetsAt && evidence.probeAccount && canRefresh && !attempt.started &&
    (!speed || speed === "default") && !ctx.signal?.aborted && !ctx.hasPendingMessages()) {
    const account = chat ? await attempt.account : undefined;
    if (!chat || account) resetsAt = await probeAccount(model, ctx, evidence, chat, account);
  }
  return { errorMessage: failure.errorMessage, resetsAt, confirmed: evidence.confirmed || resetsAt !== undefined };
}

export async function confirmedChatQuota(attempt, model, speed, ctx) {
  const quota = await quotaFailure(attempt, model, speed, ctx, true, true);
  if (!quota?.confirmed) return;
  return { resetsAt: quota.resetsAt, auto: !attempt.started && !ctx.hasPendingMessages() };
}

function explain(data, text) {
  data.content += `\n\n${text}`;
  data.details.report.text = text;
  data.details.subagent.transcript.push({ role: "error", text });
  return data;
}

export async function runQuotaPolicy({ sub, entry, ctx, invoke, setStatus, switchWorker }) {
  const attempt = async (speed, canRefresh) => {
    sub.quotaAttempt = {};
    const data = await invoke();
    const quota = data.status === "failed" && await quotaFailure(sub.quotaAttempt, sub.model, speed, ctx, canRefresh);
    return { data, quota };
  };
  const policy = entry.onQuota;
  const first = await attempt(entry.speed, Boolean(policy));
  const { data, quota } = first;
  if (!quota) return data;
  const cannotRetry = (reason) => explain(data, `${quota.errorMessage}\n\n${reason}`);
  if (!policy) return explain(data, quota.errorMessage);
  if (sub.quotaAttempt.started) return cannotRetry("Not retried because the case already produced output or started a tool. Review its work before retrying.");
  const stop = () => {
    const text = "Quota recovery cancelled. The case was not restarted.";
    setStatus("stopped");
    data.status = data.details.report.status = data.details.subagent.status = "stopped";
    data.details.subagent.flow = sub.flow;
    return explain(data, text);
  };
  const interrupted = () => ctx.signal.aborted || ctx.hasPendingMessages();
  if (interrupted()) return stop();
  if (!quota.confirmed) return cannotRetry("Could not confirm an exhausted account quota for this model. Check Providers before retrying.");
  let target = entry;
  let model = sub.model;
  if (policy.kind === "wait") {
    const { resetsAt } = quota;
    if (!resetsAt || resetsAt <= Date.now()) return cannotRetry("The provider did not give a trustworthy future reset time. Check Providers before retrying.");
    sub.worker.close();
    sub.flow = { ...sub.flow, waitUntil: resetsAt };
    setStatus("waiting");
    const signal = AbortSignal.any([ctx.signal, sub.controller.signal]);
    try {
      while (Date.now() < resetsAt) await delay(Math.min(resetsAt - Date.now(), 2_147_483_647), undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      const { waitUntil: _waitUntil, ...flow } = sub.flow;
      sub.flow = flow;
    }
    if (signal.aborted || interrupted()) return stop();
    record(sub, "orchestrator", "The provider quota reset time passed; restarting this case once.");
  } else {
    target = policy.target;
    model = ctx.modelRegistry.getAvailable().find((item) => item.provider === target.provider && item.id === target.id);
    if (!model) return cannotRetry("The fallback model is no longer available. Choose a connected fallback in Settings.");
    sub.flow = { ...sub.flow, provider: model.provider, fallbackFrom: sub.model.name };
    record(sub, "orchestrator", `Provider quota reached. Switching from ${sub.model.name} to ${model.name}; no tools had run.`);
  }
  switchWorker(model, { ...target, subagent: entry.subagent });
  const second = await attempt(target.speed);
  return second.quota ? explain(second.data, `${second.quota.errorMessage}\n\nQuota recovery has already been attempted. The case was not retried again.`) : second.data;
}
