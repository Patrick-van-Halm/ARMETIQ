import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { useToast } from "../components/ui/toast";
import { errorText } from "../engine/pi-events";
import {
  IssueSyncFreshness,
  issueSyncInterval,
  recordIssueSync,
} from "./issue-sync-freshness";
import { useIssueSyncSetting } from "./issue-sync-setting";
import {
  type IssueSource,
  providerName,
  type RemoteIssue,
  sameTracker,
  sourceKey,
} from "./issue-tracker";
import { mergeIssues, type Todo } from "./todo-store";

export function IssueSync({
  workspace,
  stack,
  hasRemote,
  todos,
  update,
}: {
  workspace: string;
  /** Stacks sync every member's tracker instead of offering a picker. */
  stack: boolean;
  hasRemote: boolean;
  todos: Todo[];
  update: (change: (current: Todo[]) => Todo[]) => void;
}) {
  const [autoSync] = useIssueSyncSetting();
  const [sources, setSources] = useState<IssueSource[]>();
  const [selected, setSelected] = useState("");
  const [scanError, setScanError] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncError, setSyncError] = useState("");
  const toast = useToast();

  const [checkedRemote, setCheckedRemote] = useState(false);
  async function detect(checkRemote = false) {
    try {
      setSources(
        await invoke<IssueSource[]>("detect_issue_sources", { checkRemote }),
      );
      setCheckedRemote(checkRemote);
    } catch (cause) {
      setScanError(errorText(cause, "Could not detect issue trackers."));
    }
  }

  const detectOnOpen = useEffectEvent(() => void detect());
  useEffect(() => {
    // aislop-ignore-next-line react/set-state-in-effect -- discovery updates state only after the IPC request completes
    detectOnOpen();
  }, []);

  const source =
    sources?.find((item) => sourceKey(item) === selected) ??
    sources?.find((item) => item.provider !== "bitbucket") ??
    sources?.[0];

  // One entry per tracker: stack members can share a remote.
  const targets = stack
    ? (sources ?? []).filter(
        (item, index, all) =>
          item.provider !== "bitbucket" &&
          all.findIndex((other) => sameTracker(other, item)) === index,
      )
    : source && source.provider !== "bitbucket"
      ? [source]
      : [];
  const sourceId = targets.map(sourceKey).join("\n");
  const tracking = todos.some(
    ({ issue }) =>
      issue && targets.some((target) => sameTracker(issue.source, target)),
  );
  const refreshTracked = useEffectEvent(() => {
    if (document.visibilityState === "visible") void sync();
  });

  useEffect(() => {
    if (!autoSync || !sourceId || !tracking) return;
    const timer = window.setInterval(refreshTracked, issueSyncInterval);
    return () => window.clearInterval(timer);
  }, [autoSync, sourceId, tracking]);

  async function sync() {
    if (!targets.length || busy) return;
    setBusy(true);
    setSyncError("");
    let synced = 0;
    let unconfirmed = 0;
    // Group by message so one sign-in problem is not repeated per repository.
    const failures = new Map<string, string[]>();
    for (const target of targets) {
      try {
        const result = await syncSource(target);
        synced += result.synced;
        unconfirmed += result.missing;
      } catch (cause) {
        const message = errorText(cause, "Could not sync issues.");
        failures.set(message, [
          ...(failures.get(message) ?? []),
          target.repository,
        ]);
      }
    }
    setBusy(false);
    const failed = [...failures.values()].flat().length;
    setSyncError(
      [...failures]
        .map(([message, repos]) =>
          targets.length === 1
            ? message
            : `${repos.length === targets.length ? "All repositories" : repos.length === 1 ? repos[0] : `${repos.length} repositories`}: ${message}`,
        )
        .join("\n"),
    );
    if (failed === targets.length) return;
    toast.show({
      id: "issue-sync",
      tone: synced && !unconfirmed ? "success" : "info",
      message: unconfirmed
        ? `Synced ${synced} · ${unconfirmed} not confirmed`
        : synced
          ? `Synced ${synced} issues`
          : "No open issues to import.",
    });
  }

  async function syncSource(source: IssueSource) {
    const linkedNumbers = [
      ...new Set(
        todos.flatMap(({ issue }) =>
          issue && sameTracker(issue.source, source) ? [issue.number] : [],
        ),
      ),
    ];
    const found = new Map<number, RemoteIssue>();
    for (
      let offset = 0;
      offset < Math.max(1, linkedNumbers.length);
      offset += 100
    ) {
      const batch = await invoke<RemoteIssue[]>("sync_issues", {
        source,
        linkedNumbers: linkedNumbers.slice(offset, offset + 100),
      });
      for (const issue of batch) found.set(issue.number, issue);
    }
    const checkedAt = new Date().toISOString();
    recordIssueSync(workspace, source, checkedAt);
    update((current) =>
      mergeIssues(current, workspace, source, [...found.values()], checkedAt),
    );
    const missing = linkedNumbers.filter((number) => !found.has(number)).length;
    return { synced: found.size, missing };
  }

  return (
    <div className="space-y-1 px-1 text-xs">
      <div className="flex min-w-0 items-center gap-1">
        {stack && targets.length > 1 ? (
          <HoverCard
            content={targets.map((item) => item.repository).join("\n")}
          >
            <p className="min-w-0 flex-1 truncate text-muted-foreground">
              {targets.length} issue trackers
            </p>
          </HoverCard>
        ) : !stack && source && sources && sources.length > 1 ? (
          <select
            aria-label="Issue repository"
            className="h-7 min-w-0 flex-1 truncate rounded-md border border-input bg-background px-1"
            disabled={busy}
            value={sourceKey(source)}
            onChange={(event) => {
              setSelected(event.target.value);
              setSyncError("");
            }}
          >
            {sources.map((item) => (
              <option key={sourceKey(item)} value={sourceKey(item)}>
                {providerName[item.provider]} · {item.repository}
              </option>
            ))}
          </select>
        ) : (
          <ExtendingText className="flex-1 text-muted-foreground">
            {stack && targets[0]
              ? `${providerName[targets[0].provider]} · ${targets[0].repository}`
              : source
                ? `${providerName[source.provider]} · ${source.repository}`
                : scanError
                  ? "Trackers unavailable"
                  : sources
                    ? hasRemote && !checkedRemote
                      ? "No local trackers"
                      : "No supported Git remote found"
                    : "Finding issue trackers…"}
          </ExtendingText>
        )}
        {targets.length > 0 && (
          <IssueSyncFreshness
            workspace={workspace}
            targets={targets}
            todos={todos}
          />
        )}
        {targets.length > 0 && (
          <HoverCard
            content={
              stack
                ? "Import open issues and refresh tracked issues from detected repositories"
                : "Import open issues and refresh tracked issues"
            }
            align="end"
          >
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              aria-label={busy ? "Syncing issues" : "Sync issues"}
              onClick={() => void sync()}
            >
              <RefreshCw
                aria-hidden="true"
                className={busy ? "motion-safe:animate-spin" : undefined}
              />
            </Button>
          </HoverCard>
        )}
        {hasRemote && !checkedRemote && (sources || scanError) ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setScanError("");
              setSources(undefined);
              void detect(true);
            }}
          >
            Check remote
          </Button>
        ) : (
          (scanError || sources?.length === 0) && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setScanError("");
                setSources(undefined);
                void detect(checkedRemote);
              }}
            >
              Retry
            </Button>
          )
        )}
      </div>
      {(scanError || syncError) && (
        <InlineError compact message={scanError || syncError} />
      )}
      {source?.provider === "bitbucket" && !targets.length && (
        <p className="text-muted-foreground">
          Bitbucket Cloud no longer tracks issues. Jira sync is not available
          yet.
        </p>
      )}
    </div>
  );
}
