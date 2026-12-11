import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { record } from "../engine/pi-events";

export type UsageWindow = {
  label: string;
  usedPercent: number;
  resetsAt: number | null;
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
  return [
    {
      label,
      usedPercent: Math.max(0, Math.min(100, usedPercent)),
      resetsAt: number(item?.resetsAt) || null,
    },
  ];
}

function readReset(value: unknown): UsageReset[] {
  const item = record(value);
  const id = text(item?.id);
  if (!id) return [];
  return [
    {
      id,
      title: text(item?.title) ?? "Full reset",
      description: text(item?.description),
      expiresAt: number(item?.expiresAt),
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

// One store for the app: every engine reports the same accounts.
let usage: Record<string, ProviderUsage> = {};
const subscribers = new Set<() => void>();
let started = false;

function merge(entries: unknown[]) {
  const next = { ...usage };
  for (const entry of entries) {
    const reading = readUsage(entry);
    if (
      reading &&
      reading.updatedAt >= (next[reading.provider]?.updatedAt ?? 0)
    )
      next[reading.provider] = reading;
  }
  usage = next;
  for (const notify of subscribers) notify();
}

function start() {
  if (started) return;
  started = true;
  invoke<unknown>("provider_usage").then(
    (saved) => merge(Object.values(record(saved) ?? {})),
    () => {
      // Readings still arrive from the engine.
    },
  );
  void listen<unknown>("provider-usage", ({ payload }) => {
    if (Array.isArray(payload)) merge(payload);
  });
}

function subscribe(notify: () => void) {
  start();
  subscribers.add(notify);
  return () => subscribers.delete(notify);
}

/** The latest usage reading for each provider that reports one. */
export function useProviderUsage() {
  return useSyncExternalStore(subscribe, () => usage);
}

/** Asks the engine for fresh readings; they arrive through the store. */
export function refreshProviderUsage() {
  return invoke("refresh_provider_usage");
}

export async function redeemUsageReset(provider: string, credit: string) {
  const result = record(
    await invoke<unknown>("redeem_usage_reset", { provider, credit }),
  );
  return {
    ok: result?.ok === true,
    message: text(result?.message) ?? "The reset could not be confirmed.",
  };
}

/** The most used window, which decides when the provider stops answering. */
export function tightestWindow(reading: ProviderUsage | undefined) {
  return reading?.windows.reduce<UsageWindow | null>(
    (top, window) =>
      !top || window.usedPercent > top.usedPercent ? window : top,
    null,
  );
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
