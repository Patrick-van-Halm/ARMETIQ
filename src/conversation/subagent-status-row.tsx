import { ChevronRight, CircleCheck, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ExtendingText } from "@/components/ui/extending-text";
import type { SubagentStatus } from "../engine/pi-events";
import { isStackReportPending, repoLabel } from "../engine/stack-execution";
import {
  flowReportText,
  modelText,
  quotaWaitText,
  type Reviews,
} from "./agent-flow-view";
import { Markdown } from "./lazy-markdown";
import type { ExecutionRow } from "./stack-tool-execution";
import { caseTaskTitle, workerLabel } from "./subagent-row";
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

export const blocked = (status: SubagentStatus) =>
  status === "Failed" ||
  status === "Stopped" ||
  status === "Timed out" ||
  status === "Interrupted";

export type DraftNext = (text: string) => void;

/** How a row reads at a glance; the engine reports a quota wait as waiting, not as a question. */
function rowState(item: ExecutionRow) {
  const quota = quotaWaitText(item);
  const pending = isStackReportPending(item);
  return {
    quota,
    pending,
    working: item.status === "Running" && !quota,
    failed: blocked(item.status),
    done: item.status === "Finished" && !pending && !quota,
  };
}

/** Lower is more urgent: questions, then failures, pending reports, work in progress and queued work. */
export function attention(item: ExecutionRow) {
  const { quota, pending, working, failed, done } = rowState(item);
  if (item.status === "Waiting" && !quota) return 0;
  if (failed) return 1;
  if (pending) return 2;
  if (working || quota) return 3;
  return done ? 5 : 4;
}

function StatusIcon({ item }: { item: ExecutionRow }) {
  const { quota, pending, working, failed, done } = rowState(item);
  if (working)
    return (
      <LoaderCircle
        aria-hidden="true"
        className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
      />
    );
  if (done)
    return (
      <CircleCheck
        aria-hidden="true"
        className="size-3.5 shrink-0 text-success"
      />
    );
  return (
    <span
      aria-hidden="true"
      className={`mx-0.5 size-2.5 shrink-0 rounded-full ${quota ? "bg-primary" : item.status === "Waiting" || pending ? "bg-warning" : failed ? "bg-destructive" : "bg-muted-foreground"}`}
    />
  );
}

function StatusText({
  item,
  repository,
}: {
  item: ExecutionRow;
  repository: boolean;
}) {
  const { quota, pending, working, failed, done } = rowState(item);
  return (
    <>
      <span
        className={`${done && !repository ? "sr-only" : ""} ${quota ? "min-w-0 truncate" : "shrink-0"} ${pending ? "text-warning" : failed ? "text-destructive" : working || quota ? "text-primary" : "text-muted-foreground"}`}
      >
        {done && repository
          ? "Completed"
          : pending
            ? "Report pending"
            : (quota ?? labels[item.status])}
      </span>
      {working && item.startedAt !== undefined && (
        <RunningDuration startedAt={item.startedAt} />
      )}
    </>
  );
}

/** The first line of a repository task, when one was recorded. */
const taskLine = (item: ExecutionRow) =>
  item.task.trim().split("\n", 1)[0] || item.name || "";

/** The row's one-line summary: a repository task, or the tool a direct call ran. */
function rowSummary(item: ExecutionRow, reviews: Reviews | undefined) {
  if (item.repo)
    return (
      taskLine(item) ||
      (item.direct
        ? `Ran ${item.model}`
        : modelText(item)
          ? `${modelText(item)} worker`
          : "Repository task")
    );
  return [caseTaskTitle(item), reviews?.summary, modelText(item)]
    .filter(Boolean)
    .join(" · ");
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

export function RunDisclosure({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <details className="group/run">
      <summary className="flex min-h-7 cursor-pointer list-none items-center gap-1 rounded-sm text-muted-foreground hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none">
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 transition-transform group-open/run:rotate-90 motion-reduce:transition-none"
        />
        {label}
      </summary>
      {children}
    </details>
  );
}

/** One run. `nested` rows sit under their repository's row, so they leave out the repository name. */
export function SubagentStatusRow({
  item,
  reviews,
  onDraftNext,
  nested = false,
  operation,
  children,
}: {
  item: ExecutionRow;
  reviews?: Reviews | undefined;
  onDraftNext?: DraftNext | undefined;
  nested?: boolean;
  operation?: string | undefined;
  children?: ReactNode;
}) {
  const { quota, pending, working, failed } = rowState(item);
  const repository = Boolean(item.repo && !nested);
  const continuation = onDraftNext ? nextStep(item) : undefined;
  const line = rowSummary(item, reviews);
  const address = item.repoAddress && repoLabel(item.repoAddress);
  const detail =
    item.repo &&
    [
      address !== item.repo && address,
      item.direct
        ? "Run directly by the coordinator"
        : !line.startsWith(modelText(item)) && item.model,
      operation && `Coordinator ran ${operation}`,
    ]
      .filter(Boolean)
      .join(" · ");
  const metadata = detail && (
    <p className="mb-1 wrap-anywhere text-muted-foreground">{detail}</p>
  );
  const transcript = item.transcript.length > 0 && (
    <SubagentTranscript
      run={item}
      running={working || item.status === "Waiting"}
      scroll={false}
    />
  );
  return (
    <Collapsible>
      <CollapsibleTrigger
        className={`flex min-h-8 w-full data-[state=open]:[&>svg:last-child]:rotate-90 min-w-0 cursor-pointer items-center gap-2 py-1 pr-3 text-left hover:bg-accent/60 focus-visible:-outline-offset-2 ${nested ? "pl-1" : "pl-3"}`}
      >
        <StatusIcon item={item} />
        {!nested && (
          <ExtendingText
            className={
              repository
                ? "min-w-0 flex-1 font-medium"
                : "max-w-[55%] shrink-0 font-medium"
            }
          >
            {workerLabel(item)}
          </ExtendingText>
        )}
        {!repository && (
          <span
            className={`min-w-0 flex-1 truncate ${nested && !item.direct ? "" : "text-muted-foreground"}`}
          >
            {line}
          </span>
        )}
        <StatusText item={item} repository={repository} />
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent
        className={`pr-3 pb-2 ${repository ? "ml-[18px] border-l border-border pl-4" : nested ? "pl-7" : "pl-3"}`}
      >
        {repository && (
          <p className="mb-1 line-clamp-3 whitespace-pre-wrap wrap-anywhere leading-5">
            {item.task || line}
          </p>
        )}
        {reviews && (
          <p className="mb-1 wrap-anywhere text-muted-foreground">
            {reviews.detail}
          </p>
        )}
        {!repository && metadata}
        {quota && (
          <p className="mb-1 wrap-anywhere text-muted-foreground">
            The provider quota ran out. {quota}; this case restarts once after
            the reset. Stop the run to cancel it.
          </p>
        )}
        {!repository && item.task && (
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
          <Markdown
            text={flowReportText(item, item.result)}
            className="mb-2 leading-5"
          />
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
        {!repository && transcript && (
          <details open={!failed}>
            <summary className="cursor-pointer rounded-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              Recorded activity and checks
            </summary>
            {transcript}
          </details>
        )}
        {continuation && onDraftNext && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="my-1"
            onClick={() => onDraftNext(continuation)}
          >
            Draft next step
          </Button>
        )}
        {children}
        {repository && (metadata || transcript) && (
          <RunDisclosure label="Execution details">
            {metadata}
            {transcript}
          </RunDisclosure>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
