import { Bot, ChevronRight, FolderGit2, LoaderCircle } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ExtendingText } from "@/components/ui/extending-text";
import type { SubagentStatus } from "../engine/pi-events";
import { isStackReportPending } from "../engine/stack-execution";
import { Markdown } from "./lazy-markdown";
import type { ExecutionRow } from "./stack-tool-execution";
import { subagentLabel } from "./subagent-row";
import { SubagentTranscript } from "./subagent-transcript";
import { RunningDuration } from "./tool-runtime";

const labels = {
  Queued: "Queued",
  "Awaiting report": "Report pending",
  Interrupted: "Interrupted",
  "Timed out": "Timed out",
  Running: "Working",
  Waiting: "Asked a question",
  Finished: "Finished",
  Failed: "Failed",
  Stopped: "Stopped",
} satisfies Record<SubagentStatus, string>;

const blocked = (status: SubagentStatus) =>
  status === "Failed" ||
  status === "Stopped" ||
  status === "Timed out" ||
  status === "Interrupted";

type DraftNext = (text: string) => void;

function summary(subagents: ExecutionRow[], repos: boolean) {
  const count = (status: SubagentStatus) =>
    subagents.filter((item) => item.status === status).length;
  const pending = subagents.filter(isStackReportPending).length;
  const failures = subagents.filter((item) => blocked(item.status)).length;
  const parts = [
    [count("Queued"), "queued"],
    [count("Running"), "working"],
    [pending, "reports pending"],
    [count("Waiting"), "waiting for an answer"],
    [failures, "blocked or stopped"],
  ].flatMap(([total, text]) => (total ? [`${total} ${text}`] : []));
  return parts.length
    ? parts.join(" · ")
    : repos
      ? "Work finished"
      : "All reported";
}

function nextStep(item: ExecutionRow): string | undefined {
  const repo = item.repoAddress ?? item.repo;
  if (!repo || isStackReportPending(item)) return undefined;
  if (item.status === "Waiting")
    return `Answer the question from ${repo} (task ${item.id}): `;
  if (!blocked(item.status)) return undefined;
  const reference = item.direct
    ? `the last ${item.model} call`
    : `task ${item.id}`;
  return [
    `Review the current diff in ${repo} before continuing ${reference}. Verify which changes or remote actions already took effect, and do only the work that remains. If still blocked, tell me what is needed.`,
    item.task && `Original task:\n${item.task}`,
    item.result && `Saved context:\n${item.result}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function SubagentStatusRow({
  item,
  onDraftNext,
}: {
  item: ExecutionRow;
  onDraftNext?: DraftNext | undefined;
}) {
  const label = item.repo ?? subagentLabel(item.id, item.name);
  const working = item.status === "Running";
  const failed = blocked(item.status);
  const pending = isStackReportPending(item);
  const continuation = onDraftNext ? nextStep(item) : undefined;
  return (
    <Collapsible className="group/worker">
      <CollapsibleTrigger className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-1 text-left hover:bg-accent/60 focus-visible:-outline-offset-2">
        {working ? (
          <LoaderCircle
            aria-hidden="true"
            className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
          />
        ) : (
          <span
            aria-hidden="true"
            className={`size-2.5 shrink-0 rounded-full ${item.status === "Waiting" || pending ? "bg-warning" : failed ? "bg-destructive" : "bg-muted-foreground"}`}
          />
        )}
        <ExtendingText className="font-medium">{label}</ExtendingText>
        <span className="min-w-0 shrink truncate text-muted-foreground">
          {(item.repo && item.task.trim().split("\n", 1)[0]) || item.model}
        </span>
        <span
          className={`ml-auto shrink-0 ${pending ? "text-warning" : failed ? "text-destructive" : working ? "text-primary" : "text-muted-foreground"}`}
        >
          {pending ? "Report pending" : labels[item.status]}
        </span>
        {working && item.startedAt !== undefined && (
          <RunningDuration startedAt={item.startedAt} />
        )}
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/worker:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-3 pb-2">
        {item.repo && (item.repoAddress || item.model) && (
          <p className="mb-1 wrap-anywhere text-muted-foreground">
            {[item.repoAddress, item.model].filter(Boolean).join(" · ")}
          </p>
        )}
        {item.task && (
          <p className="mb-2 line-clamp-3 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
            {item.task}
          </p>
        )}
        {working && item.lastProgressAt !== undefined && (
          <p className="mb-2 text-muted-foreground">
            Last update: <RunningDuration startedAt={item.lastProgressAt} /> ago
          </p>
        )}
        {pending && (
          <p className="mb-2 text-muted-foreground">
            {item.status === "Awaiting report"
              ? "The call returned before its task reported."
              : `Task ${labels[item.status].toLowerCase()}. Its report hasn’t reached the coordinator yet.`}
          </p>
        )}
        {item.status === "Interrupted" && (
          <p className="mb-2 text-muted-foreground">
            No final outcome was recorded. Review this repository’s current
            changes from the stack overview before continuing.
          </p>
        )}
        {item.result && (
          <Markdown text={item.result} className="mb-2 leading-5" />
        )}
        {item.pullRequests
          ?.filter(({ url }) => !item.result?.includes(url))
          .map(({ url, created }) => (
            <Markdown
              key={`${url}:${created}`}
              text={`[${created ? "Pull request created" : "Pull request found"}](${url})`}
              className="mb-2 leading-5"
            />
          ))}
        {item.transcript.length > 0 && (
          <details open={!failed}>
            <summary className="cursor-pointer rounded-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              Recorded activity and checks
            </summary>
            <SubagentTranscript
              run={item}
              running={working || item.status === "Waiting"}
              scroll={false}
            />
          </details>
        )}
        {continuation && onDraftNext && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="mt-1"
            onClick={() => onDraftNext(continuation)}
          >
            Draft next step
          </Button>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Execution and recorded outcomes for this conversation, above the composer. */
export function SubagentPanel({
  subagents,
  onDraftNext,
}: {
  subagents: ExecutionRow[];
  onDraftNext?: DraftNext | undefined;
}) {
  const [open, setOpen] = useState(true);
  const waiting = subagents.find(({ status }) => status === "Waiting");
  const waitingRow = useRef<HTMLLIElement>(null);
  if (!subagents.length) return null;
  const repos = subagents.every((item) => item.repo);
  const title = repos ? "Repository work" : "Subagents";
  const Icon = repos ? FolderGit2 : Bot;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="group/panel mb-2 max-h-[45dvh] overflow-auto rounded-lg border border-border bg-card text-xs"
    >
      <section aria-label={title}>
        <CollapsibleTrigger className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-left focus-visible:-outline-offset-2">
          <Icon aria-hidden="true" className="size-3.5 text-primary" />
          <span className="font-medium text-primary">{title}</span>
          <span
            role="status"
            className="min-w-0 truncate text-muted-foreground"
          >
            {summary(subagents, repos)}
          </span>
          <ChevronRight
            aria-hidden="true"
            className="ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/panel:rotate-90 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
        {waiting && (
          <Button
            type="button"
            className="ml-2 mb-1"
            size="xs"
            variant="outline"
            onClick={() => {
              setOpen(true);
              requestAnimationFrame(() => {
                waitingRow.current?.querySelector("button")?.focus();
              });
            }}
          >
            Jump to waiting agent
          </Button>
        )}
        <CollapsibleContent>
          <ul className="divide-y divide-border border-t border-border">
            {subagents.map((item) => (
              <li
                key={item.id}
                ref={item.id === waiting?.id ? waitingRow : undefined}
              >
                <SubagentStatusRow item={item} onDraftNext={onDraftNext} />
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
