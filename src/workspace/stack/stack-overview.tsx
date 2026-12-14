import { invoke } from "@tauri-apps/api/core";
import { Check, ChevronDown, GitBranch, Layers, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ExtendingText } from "@/components/ui/extending-text";
import { InlineError } from "@/components/ui/inline-error";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Markdown } from "../../conversation/lazy-markdown";
import { stackResumeEvidence } from "../../conversation/session-resume-evidence";
import { SubagentTranscript } from "../../conversation/subagent-transcript";
import { displayPath } from "../../display-path";
import type { LiveSubagent, TimelineItem } from "../../engine/pi-events";
import { isStackReportPending } from "../../engine/stack-execution";

type Repository = {
  label: string;
  path: string;
  environment: string;
  remote: boolean;
} & (
  | { availability: "notChecked" }
  | { availability: "unavailable"; detail: string }
  | {
      availability: "available";
      branch: string | null;
      upstream: string | null;
      ahead: number;
      behind: number;
      changed: number;
    }
);

function RepositoryStatus({ repo }: { repo: Repository }) {
  if (repo.availability === "notChecked")
    return <span>Remote status not checked</span>;
  if (repo.availability === "unavailable") {
    return (
      <span className="break-words text-destructive">
        Unavailable · {repo.detail}
      </span>
    );
  }
  const upstream = repo.upstream
    ? `${repo.upstream}${repo.ahead ? ` · ${repo.ahead} ahead` : ""}${repo.behind ? ` · ${repo.behind} behind` : ""}`
    : "No upstream";
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <GitBranch aria-hidden="true" className="size-3 shrink-0" />
        <ExtendingText className="font-mono">
          {repo.branch ?? "Detached HEAD"}
        </ExtendingText>
        <span className="shrink-0">
          · {repo.changed ? `${repo.changed} changed` : "Clean"}
        </span>
      </span>
      <ExtendingText>{upstream}</ExtendingText>
    </>
  );
}

export function StackOverview({
  name,
  workspaceRoot,
  member,
  refresh,
  items,
  workers,
  onMemberChange,
  onDraftRetry,
}: {
  name: string;
  workspaceRoot: string;
  member: string | null;
  refresh: number;
  items: readonly TimelineItem[];
  workers: readonly LiveSubagent[];
  onMemberChange: (member: string | null) => void;
  onDraftRetry?: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [repos, setRepos] = useState<Repository[]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const hasRemote = repos?.some((repo) => repo.remote);
  const evidence =
    open && repos
      ? stackResumeEvidence(
          repos.map(({ label }) => label),
          items,
          workers,
        )
      : undefined;
  const request = useRef(0);
  const lastCheck = useRef(false);
  const failed = repos?.flatMap((repo) => {
    const run = evidence?.get(repo.label)?.latest;
    return run?.status === "Failed" && repo.availability === "available"
      ? [{ repo, run }]
      : [];
  });
  const readyCount =
    repos?.filter((repo) => repo.availability === "available").length ?? 0;
  const uncheckedCount =
    repos?.filter((repo) => repo.availability === "notChecked").length ?? 0;
  const unavailableCount = (repos?.length ?? 0) - readyCount - uncheckedCount;

  function draftRetry() {
    if (!onDraftRetry || !failed?.length) return;
    const targets = failed.map(({ repo, run }) =>
      JSON.stringify({
        repository: repo.label,
        target: run.repoAddress ?? repo.label,
        environment: repo.environment,
        worker: run.id,
        previousTask: run.task,
      }),
    );
    onDraftRetry(
      [
        "Retry only the failed stack work listed below. Do not rerun or modify successful or interrupted targets.",
        "Inspect each listed checkout and its failed worker’s result before continuing. Preserve existing changes and report the resulting changes and checks per repository.",
        ...targets,
      ].join("\n"),
    );
    setOpen(false);
  }

  const load = useCallback(
    async (checkRemote: boolean) => {
      const id = ++request.current;
      lastCheck.current = checkRemote;
      setPending(true);
      setError(undefined);
      try {
        const refreshed = await invoke<Repository[]>("workspace_stack_status", {
          workspaceRoot,
          checkRemote,
        });
        if (request.current !== id) return;
        setRepos((previous) =>
          refreshed.map((repo) =>
            repo.availability === "notChecked"
              ? (previous?.find(
                  (old) =>
                    old.label === repo.label &&
                    old.path === repo.path &&
                    old.environment === repo.environment,
                ) ?? repo)
              : repo,
          ),
        );
      } catch (detail) {
        if (request.current === id) setError(String(detail));
      } finally {
        if (request.current === id) setPending(false);
      }
    },
    [workspaceRoot],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh signals that repository status may have changed.
  useEffect(() => {
    if (!open) return;
    // Git often emits several HEAD events for a single switch.
    const timer = window.setTimeout(() => void load(false), 80);
    return () => window.clearTimeout(timer);
  }, [open, refresh, load]);
  const choose = (label: string | null) => {
    onMemberChange(label);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) request.current++;
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          aria-label={`Repositories in ${name}. Repository scope: ${member ?? "All repositories"}`}
          className="max-w-[35%] shrink-0"
          size="sm"
          variant="outline"
        >
          <Layers aria-hidden="true" />
          <span className="hidden min-w-0 truncate @xs:inline">
            {member ?? name}
          </span>
          <ChevronDown aria-hidden="true" className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Stack repositories"
        className="max-h-(--radix-popover-content-available-height) w-[min(25rem,calc(100vw-1.5rem))] overflow-auto"
      >
        <div className="px-2 py-1">
          <h2 className="min-w-0 font-medium">
            <ExtendingText>{name}</ExtendingText>
          </h2>
          <p className="text-xs text-muted-foreground">
            Select a repository to scope Files, Changes, Terminal and Actions.
          </p>
        </div>
        {repos && repos.length > 0 && (
          <>
            <p
              className="px-2 text-xs text-muted-foreground"
              aria-live="polite"
            >
              Readiness: {readyCount} ready · {uncheckedCount} not checked ·{" "}
              {unavailableCount} unavailable
            </p>
            <div className="flex flex-wrap gap-1">
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => void load(false)}
              >
                <RefreshCw aria-hidden="true" />
                {hasRemote ? "Refresh local status" : "Refresh status"}
              </Button>
              {hasRemote && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => void load(true)}
                >
                  Check remote status
                </Button>
              )}
              {onDraftRetry && failed && failed.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={draftRetry}
                >
                  Draft retry for {failed.length} failed{" "}
                  {failed.length === 1 ? "repository" : "repositories"}
                </Button>
              )}
            </div>
          </>
        )}
        {pending && (
          <p role="status" className="px-2 text-xs text-muted-foreground">
            Checking repository status…
          </p>
        )}
        {error && (
          <InlineError
            compact
            message="Could not load repository status."
            detail={error}
            action={{
              label: "Try again",
              onClick: () => void load(lastCheck.current),
            }}
          />
        )}
        {repos?.length === 0 && (
          <p className="px-2 text-sm text-muted-foreground">
            No repositories in this stack.
          </p>
        )}
        {Boolean(repos?.length) && (
          <div className="divide-y divide-border">
            <button
              type="button"
              aria-pressed={member === null}
              className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={() => choose(null)}
            >
              <Check
                aria-hidden="true"
                className={`size-4 ${member === null ? "" : "invisible"}`}
              />
              All repositories
              {hasRemote && (
                <span className="ml-auto text-xs font-normal text-muted-foreground">
                  Local diffs only
                </span>
              )}
            </button>
            {repos?.map((repo) => {
              const saved = evidence?.get(repo.label);
              const last = saved?.latest;
              const report = saved?.report;
              const reportText = report?.text ?? last?.result;
              const reportLabel = report
                ? report.status === "Waiting"
                  ? "Saved question"
                  : "Last saved report"
                : "Saved outcome";
              const recordedRun = last?.transcript.length ? last : report?.run;
              return (
                <div key={repo.label}>
                  <button
                    type="button"
                    aria-label={`Select ${repo.label} to view changes`}
                    aria-pressed={member === repo.label}
                    className="flex w-full items-start gap-2 rounded-md px-2 py-2 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    onClick={() => choose(repo.label)}
                  >
                    <Check
                      aria-hidden="true"
                      className={`mt-0.5 size-4 shrink-0 ${member === repo.label ? "" : "invisible"}`}
                    />
                    <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <ExtendingText className="min-w-0 text-sm font-medium text-foreground">
                          {repo.label}
                        </ExtendingText>
                        <ExtendingText className="min-w-0">
                          {repo.environment}
                        </ExtendingText>
                      </span>
                      <span className="block wrap-anywhere">
                        {displayPath(repo.path)}
                      </span>
                      <RepositoryStatus repo={repo} />
                    </span>
                  </button>
                  {last && (
                    <div className="space-y-1 px-2 pb-2 pl-8 text-xs text-muted-foreground">
                      <p>
                        {last.status === "Interrupted"
                          ? "Interrupted · Verify current changes before continuing"
                          : isStackReportPending(last)
                            ? "Worker report pending"
                            : `Worker: ${last.status}`}
                      </p>
                      <p className="wrap-anywhere">
                        Run target: {last.repoAddress ?? repo.label} ·{" "}
                        {repo.environment}
                      </p>
                      {reportText && (
                        <details>
                          <summary className="cursor-pointer rounded-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                            {reportLabel}
                          </summary>
                          <Markdown
                            text={reportText}
                            className="mt-1 wrap-anywhere"
                          />
                        </details>
                      )}
                      {recordedRun && recordedRun.transcript.length > 0 && (
                        <details>
                          <summary className="cursor-pointer rounded-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                            Recorded activity and checks
                          </summary>
                          <SubagentTranscript
                            run={recordedRun}
                            running={
                              last.status === "Running" ||
                              last.status === "Waiting"
                            }
                            scroll={false}
                          />
                        </details>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {hasRemote && (
          <p className="px-2 text-xs text-muted-foreground">
            Check remote status or select a remote repository to connect.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
