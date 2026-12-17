import { Bot, ChevronRight, FolderGit2, Users } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useId,
  useMemo,
  useState,
} from "react";
import type {
  SubagentReport,
  TimelineItem,
  ToolActivity,
} from "../engine/pi-events";
import { AgentFlowGroup } from "./agent-flow-group";
import { Markdown } from "./lazy-markdown";
import {
  groupWorkers,
  type SubagentItem,
  sessionWorkerStates,
  summarizeWorkers,
  type WorkerState,
  type WorkerStates,
} from "./subagent-grouping";
import { DelegationRow, ReportRow } from "./subagent-messages";
import {
  SubagentRowView,
  subagentDetails,
  subagentLabel,
  workerLabel,
} from "./subagent-row";
import { SubagentTranscript } from "./subagent-transcript";
import { ToolRuntime } from "./tool-runtime";

/** A call that ran its whole worker inside it: repo work, a stack lead's subagent, or a subagent from older sessions. */
export function SubagentRow({ item }: { item: ToolActivity }) {
  const { args, output, status, subagent } = item;
  const repo = item.name === "repo_work" && typeof args?.repo === "string";
  const id = subagent?.id ?? (typeof args?.id === "string" ? args.id : null);
  const prompt = repo ? args?.prompt : args?.task;
  const task = typeof prompt === "string" ? prompt.trim() : "";
  // Hide a name that is just the task's first line, which the summary already shows.
  const name =
    subagent?.name && !task.startsWith(subagent.name)
      ? subagent.name
      : undefined;
  return (
    <SubagentRowView
      label={
        repo
          ? String(args.repo).replace(/^\d+:/, "")
          : subagent?.caseName
            ? workerLabel(subagent)
            : subagentLabel(id, name)
      }
      details={subagentDetails(subagent, task)}
      summary={task}
      status={item.replayedTaskId && repo ? "Report reused" : status}
      tone={
        status === "Failed"
          ? "error"
          : status === "Running"
            ? "active"
            : "muted"
      }
      runtime={<ToolRuntime item={item} />}
    >
      {subagent?.transcript.length ? (
        <>
          {repo && output?.trim() ? (
            <Markdown text={output.trim()} className="leading-5" />
          ) : null}
          <SubagentTranscript run={subagent} running={status === "Running"} />
          {!repo && status === "Failed" && output?.trim() && (
            <p
              dir="auto"
              className="whitespace-pre-wrap wrap-anywhere text-destructive"
            >
              {output.trim()}
            </p>
          )}
        </>
      ) : (
        <>
          {task && (
            <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
              {task}
            </p>
          )}
          <p
            dir="auto"
            className="whitespace-pre-wrap wrap-anywhere text-muted-foreground"
          >
            {output?.trim() ||
              (status === "Running"
                ? repo
                  ? "Waiting for the repository worker…"
                  : "Waiting for the subagent…"
                : "No transcript available.")}
          </p>
        </>
      )}
    </SubagentRowView>
  );
}

export type { SubagentItem } from "./subagent-grouping";

const WorkerStatesContext = createContext<WorkerStates | undefined>(undefined);

/** Lets every subagent block show a worker's latest state, even when it settled in a later reply. */
export function WorkerStatesProvider({
  items,
  children,
}: {
  items: readonly TimelineItem[];
  children: ReactNode;
}) {
  const states = useMemo(() => sessionWorkerStates(items), [items]);
  return (
    <WorkerStatesContext.Provider value={states}>
      {children}
    </WorkerStatesContext.Provider>
  );
}

const dotTone = {
  running: "bg-primary",
  failed: "bg-destructive",
  stopped: "bg-warning",
  done: "bg-muted-foreground/40",
} satisfies Record<WorkerState, string>;

function WorkerRow({ item, nested }: { item: SubagentItem; nested: boolean }) {
  if (item.kind === "subagent-report") return <ReportRow item={item} />;
  return !nested &&
    (item.delegation ||
      (item.name !== "repo_work" && !item.subagent?.transcript.length)) ? (
    <DelegationRow item={item} />
  ) : (
    <SubagentRow item={item} />
  );
}

/**
 * One block per run of subagent events. Events for the same worker share a row, and with several workers
 * the block collapses to a summary line that keeps running and failed workers visible.
 * `nested` lists a stack lead's subagents, which run inside the call and never delegate.
 */
export function SubagentGroup({
  items,
  nested = false,
}: {
  items: SubagentItem[];
  nested?: boolean;
}) {
  const flows = new Map<string, SubagentReport[]>();
  const workers: SubagentItem[] = [];
  for (const item of items) {
    const runId = item.kind === "subagent-report" && item.run.flow?.runId;
    if (runId && item.kind === "subagent-report")
      flows.set(runId, [...(flows.get(runId) ?? []), item]);
    else workers.push(item);
  }
  if (!flows.size) return <WorkerGroup items={items} nested={nested} />;
  return (
    <div className="min-w-0 space-y-2">
      {[...flows].map(([runId, reports]) => (
        <AgentFlowGroup key={runId} reports={reports} />
      ))}
      {workers.length > 0 && <WorkerGroup items={workers} nested={nested} />}
    </div>
  );
}

function WorkerGroup({
  items,
  nested,
}: {
  items: SubagentItem[];
  nested: boolean;
}) {
  const [open, setOpen] = useState(false);
  const session = useContext(WorkerStatesContext);
  const entries = useMemo(() => groupWorkers(items, session), [items, session]);
  const repos = items.every((item) =>
    item.kind === "tool" ? item.name === "repo_work" : Boolean(item.run.repo),
  );
  const team =
    !repos &&
    items.some((item) =>
      Boolean(
        item.kind === "tool" ? item.subagent?.caseName : item.run.caseName,
      ),
    );
  const title = repos ? "Repository work" : team ? "Agent team" : "Subagents";
  const Icon = repos ? FolderGit2 : team ? Users : Bot;
  const compact = entries.length > 1;
  const shown =
    compact && !open
      ? entries.filter(
          (entry) => entry.state === "running" || entry.state === "failed",
        )
      : entries;
  const listId = useId();
  const summary = summarizeWorkers(entries, repos);
  return (
    <div className="min-w-0 space-y-1.5 border-l-2 border-primary/40 pl-2.5 text-xs">
      {compact ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={`${title}: ${summary}`}
          onClick={() => setOpen((value) => !value)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left font-medium text-primary hover:bg-muted/60 focus-visible:-outline-offset-2"
        >
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{summary}</span>
          <span
            aria-hidden="true"
            className="flex shrink-0 items-center gap-0.5"
          >
            {entries.map((entry) => (
              <span
                key={entry.key}
                className={`size-1.5 rounded-full ${dotTone[entry.state]}`}
              />
            ))}
          </span>
          <ChevronRight
            aria-hidden="true"
            className={`ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
          />
        </button>
      ) : (
        <p
          aria-hidden="true"
          className="flex items-center gap-2 px-2 font-medium text-primary"
        >
          <Icon aria-hidden="true" className="size-3.5" />
          {title}
        </p>
      )}
      <ul
        id={listId}
        aria-label={title}
        hidden={shown.length === 0}
        className="divide-y divide-border border-y border-border"
      >
        {shown.map((entry) => (
          <li key={entry.key}>
            <WorkerRow item={entry.latest} nested={nested} />
          </li>
        ))}
      </ul>
    </div>
  );
}
