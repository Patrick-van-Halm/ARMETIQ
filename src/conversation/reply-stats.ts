import { useEffect, useState } from "react";
import type { TimelineItem } from "../engine/pi-events";

/** Current time, refreshed each second while `running`; otherwise undefined. */
export function useRunClock(running: boolean): number | undefined {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [running]);
  return running ? now : undefined;
}

/** Latest known time an item was active, in ms. */
export function activityEnd(item: TimelineItem): number | undefined {
  if (item.kind === "message") return item.sentAt;
  if (item.kind !== "tool") return undefined;
  if (item.endedAt !== undefined) return item.endedAt;
  return item.startedAt !== undefined && item.durationMs !== undefined
    ? item.startedAt + item.durationMs
    : item.startedAt;
}

/**
 * Total agent time: from each prompt to the last recorded activity of its reply.
 * Pi timestamps a reply message when it starts, so final text streaming is not counted.
 * While a run is in progress, pass `now` so the latest reply counts up to it.
 */
export function agentTime(items: TimelineItem[], now?: number): number {
  let total = 0;
  let start: number | undefined;
  let end: number | undefined;
  const close = () => {
    if (start !== undefined && end !== undefined && end > start)
      total += end - start;
    start = end = undefined;
  };
  for (const item of items) {
    if (item.kind === "message" && item.role === "user") {
      close();
      start = item.sentAt;
      continue;
    }
    const at = activityEnd(item);
    if (at === undefined) continue;
    start ??= at;
    end = Math.max(end ?? at, at);
  }
  if (now !== undefined && start !== undefined) end = Math.max(end ?? now, now);
  close();
  return total;
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatSentAt(at: number): string {
  const sameDay = new Date(at).toDateString() === new Date().toDateString();
  return (sameDay ? timeFormat : dateTimeFormat).format(at);
}

const tokenFormat = new Intl.NumberFormat(undefined, { notation: "compact" });

export function formatTokens(tokens: number): string {
  return `~${tokenFormat.format(tokens)} ${tokens === 1 ? "token" : "tokens"}`;
}
