import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useSyncExternalStore } from "react";
import { record } from "../engine/pi-events";
import { afterModelRefresh, queueProviderRead } from "./model-refresh";

export type UsageWindow = {
  label: string;
  usedPercent: number;
  resetsAt: number | null;
  periodSeconds: number | null;
  scope: { kind: "model" | "resource"; id: string } | null;
};
export type UsageReset = {
  id: string;
  title: string;
  description: string | null;
  expiresAt: number | null;
};
export type ProviderUsage = {
  provider: string;
  updatedAt: number;
  plan: string | null;
  balance: string | null;
  windows: UsageWindow[];
  resets: UsageReset[];
};

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function readWindow(value: unknown): UsageWindow[] {
  const item = record(value);
  const label = text(item?.label);
  const usedPercent = number(item?.usedPercent);
  if (!label || usedPercent === null) return [];
  const scope = record(item?.scope);
  const id = text(scope?.id);
  const kind = scope?.kind;
  const period = number(item?.periodSeconds);
  return [
    {
      label,
      usedPercent: Math.max(0, Math.min(100, usedPercent)),
      resetsAt: number(item?.resetsAt) || null,
      periodSeconds: period !== null && period > 0 ? period : null,
      scope:
        id && (kind === "model" || kind === "resource") ? { kind, id } : null,
    },
  ];
}

function readReset(value: unknown): UsageReset[] {
  const item = record(value);
  const id = text(item?.id);
  const expiresAt = number(item?.expiresAt);
  if (!id || (expiresAt !== null && expiresAt <= Date.now())) return [];
  return [
    {
      id,
      title: text(item?.title) ?? "Full reset",
      description: text(item?.description),
      expiresAt,
    },
  ];
}

function readUsage(value: unknown): ProviderUsage | null {
  const item = record(value);
  const provider = text(item?.provider);
  if (!provider) return null;
  return {
    provider,
    updatedAt: number(item?.updatedAt) ?? 0,
    plan: text(item?.plan),
    balance: text(item?.balance),
    windows: Array.isArray(item?.windows)
      ? item.windows.flatMap(readWindow)
      : [],
    resets: Array.isArray(item?.resets) ? item.resets.flatMap(readReset) : [],
  };
}

type UsageStatus = {
  supportsResets: boolean;
  refreshing: boolean;
  failed: boolean;
  hoverRefreshMs: number | null;
};
const empty: {
  readings: Record<string, ProviderUsage>;
  statuses: Record<string, UsageStatus>;
} = { readings: {}, statuses: {} };
type UsageSnapshot = typeof empty & {
  sourceId: string;
  versions: Record<string, number>;
};
const sessions = new Map<string, UsageSnapshot>();
export type UsageAccount = {
  sourceId: string;
  provider: string;
  revision: string | null;
};
const invalidations = new Map<
  string,
  { publishedAt: number; revision: string | null }
>();
const accountListeners = new Set<(account: UsageAccount) => void>();

export function isCurrentUsageAccount(account: UsageAccount) {
  const latest = invalidations.get(`${account.sourceId}:${account.provider}`);
  return !latest || latest.revision === account.revision;
}

export function watchUsageAccounts(listener: (account: UsageAccount) => void) {
  accountListeners.add(listener);
  start().catch(() => undefined);
  return () => {
    accountListeners.delete(listener);
  };
}
const loading = new Set<string>();
const subscribers = new Set<() => void>();
let listener: Promise<() => void> | undefined;

function notifySubscribers() {
  for (const notify of subscribers) notify();
}

function receiveUsage(payload: unknown, snapshot = false) {
  const event = record(payload);
  const processId = text(event?.processId);
  const update = record(event?.update);
  const provider = text(update?.provider);
  const sourceId = text(update?.sourceId);
  const publishedAt = number(update?.publishedAt);
  if (!processId || !provider || !sourceId || publishedAt === null) return;
  const session = sessions.get(processId);
  const previous = session?.sourceId === sourceId ? session : undefined;
  const key = `${sourceId}:${provider}`;
  const revision = text(update?.revision);
  const invalidation = invalidations.get(key);
  const invalidated = update?.invalidated === true;
  const version = previous?.versions[provider] ?? 0;
  if (
    (invalidation &&
      (publishedAt < invalidation.publishedAt ||
        (!invalidated && revision !== invalidation.revision))) ||
    publishedAt < version ||
    (snapshot && publishedAt === version)
  )
    return;
  // A prior account's live event may arrive at or after the invalidation timestamp.
  // Reconnecting clears cached views on the same host and revision, not on other hosts.
  if (invalidated && (!invalidation || revision !== invalidation.revision)) {
    invalidations.set(key, { publishedAt, revision });
    for (const [id, view] of sessions) {
      if (view.sourceId !== sourceId || id === processId) continue;
      const { [provider]: _reading, ...readings } = view.readings;
      const { [provider]: _status, ...statuses } = view.statuses;
      sessions.set(id, {
        ...view,
        readings,
        statuses,
        versions: { ...view.versions, [provider]: publishedAt },
      });
    }
    for (const listener of accountListeners)
      listener({ sourceId, provider, revision });
  }
  const readings = { ...previous?.readings };
  const statuses = { ...previous?.statuses };
  const reading = readUsage(update?.reading);
  if (reading?.provider === provider) readings[provider] = reading;
  else delete readings[provider];
  if (update?.connected === true) {
    statuses[provider] = {
      supportsResets: update.supportsResets === true,
      refreshing: update.refreshing === true,
      failed: update.failed === true,
      hoverRefreshMs: number(update.hoverRefreshMs),
    };
  } else {
    delete statuses[provider];
  }
  sessions.set(processId, {
    sourceId,
    readings,
    statuses,
    versions: { ...previous?.versions, [provider]: publishedAt },
  });
  notifySubscribers();
}

function start() {
  listener ??= listen<unknown>("provider-usage", ({ payload }) =>
    receiveUsage(payload),
  ).catch((error: unknown) => {
    listener = undefined;
    throw error;
  });
  return listener;
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  start().catch(() => undefined);
  return () => subscribers.delete(notify);
}

/** Latest readings and refresh state for a single engine process. */
export function useProviderUsage(processId: string | undefined) {
  useEffect(() => {
    if (!processId || loading.has(processId)) return;
    loading.add(processId);
    // Listen before loading to pick up the first usage event even during startup.
    void start()
      .then(() => invoke<unknown>("provider_usage", { processId }))
      .then((updates) => {
        if (!Array.isArray(updates)) return;
        for (const update of updates) receiveUsage({ processId, update }, true);
      })
      .catch(() => undefined)
      .finally(() => loading.delete(processId));
  }, [processId]);
  return useSyncExternalStore(
    subscribe,
    () => (processId ? sessions.get(processId) : undefined) ?? empty,
  );
}

/** Asks the active engine for the given providers, or all providers if omitted. */
export async function refreshProviderUsage(
  processId: string | undefined,
  providers?: string[],
) {
  if (!processId || providers?.length === 0) return;
  try {
    await start();
    await queueProviderRead(() =>
      invoke("refresh_provider_usage", { processId, providers }),
    );
  } catch (error) {
    const session = sessions.get(processId);
    if (session && providers) {
      const statuses = { ...session.statuses };
      for (const provider of providers) {
        if (statuses[provider] && !statuses[provider].refreshing) {
          statuses[provider] = { ...statuses[provider], failed: true };
        }
      }
      sessions.set(processId, { ...session, statuses });
      notifySubscribers();
    }
    throw error;
  }
}

export async function redeemUsageReset(
  processId: string | undefined,
  provider: string,
  credit: string,
) {
  if (!processId)
    return { ok: false, message: "Open a session to use a reset." };
  await afterModelRefresh();
  const result = record(
    await invoke<unknown>("redeem_usage_reset", {
      processId,
      provider,
      credit,
    }),
  );
  return {
    ok: result?.ok === true,
    message: text(result?.message) ?? "The reset could not be confirmed.",
  };
}

const dateTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** "in 2h 15m" within a day, otherwise the date and time. */
export function formatWhen(at: number, now = Date.now()) {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes}m`;
  if (minutes < 24 * 60)
    return `in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return dateTime.format(at);
}

export const formatPlan = (plan: string) =>
  plan.charAt(0).toUpperCase() + plan.slice(1).replace(/_/g, " ");
