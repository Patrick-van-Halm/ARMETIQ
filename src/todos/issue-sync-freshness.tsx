import { useEffect, useState } from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { desktopPreferences } from "../settings/desktop-preferences";
import { type IssueSource, sameTracker } from "./issue-tracker";
import type { Todo } from "./todo-store";

export const issueSyncInterval = 10 * 60_000;
const staleAfter = 3 * issueSyncInterval;
const relativeFormat = new Intl.RelativeTimeFormat(undefined, {
  numeric: "auto",
  style: "narrow",
});

function ago(then: number, now: number) {
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return relativeFormat.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return relativeFormat.format(-hours, "hour");
  return relativeFormat.format(-Math.round(hours / 24), "day");
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function syncKey(workspace: string, { provider, repository }: IssueSource) {
  return `armetiq:issues:last-sync:${JSON.stringify([workspace, provider, repository])}`;
}

export function recordIssueSync(
  workspace: string,
  source: IssueSource,
  checkedAt: string,
) {
  const key = syncKey(workspace, source);
  if ((desktopPreferences.read(key) ?? "") < checkedAt)
    desktopPreferences.write(key, checkedAt);
}

export function IssueSyncFreshness({
  workspace,
  targets,
  todos,
}: {
  workspace: string;
  targets: IssueSource[];
  todos: Todo[];
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const checks = targets.map((target) => {
    let last =
      Date.parse(desktopPreferences.read(syncKey(workspace, target)) ?? "") ||
      0;
    // Existing imports already carry the last successful check of each issue.
    for (const { issue } of todos) {
      if (issue && sameTracker(issue.source, target)) {
        last = Math.max(last, Date.parse(issue.checkedAt) || 0);
      }
    }
    return {
      repository: target.repository,
      last,
      stale: last > 0 && now - last >= staleAfter,
    };
  });
  const confirmed = checks.filter(({ last }) => last > 0);
  const updated = Math.min(...confirmed.map(({ last }) => last));
  const stale = confirmed.some((check) => check.stale);
  const incomplete = confirmed.length < checks.length;

  return (
    <HoverCard
      content={checks
        .map(
          ({ repository, last, stale }) =>
            `${repository}: ${last ? `${dateFormat.format(last)}${stale ? " (stale)" : ""}` : "Not synced yet"}`,
        )
        .join("\n")}
      align="end"
    >
      <span
        className={`shrink-0 text-xs ${stale ? "text-warning" : "text-muted-foreground"}`}
      >
        {confirmed.length
          ? `${incomplete ? "Partly synced" : "Synced"} ${ago(updated, now)}`
          : "Not synced"}
      </span>
    </HoverCard>
  );
}
