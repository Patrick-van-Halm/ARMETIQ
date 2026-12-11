import { Bot, FolderGit2 } from "lucide-react";
import type { SubagentReport, ToolActivity } from "../engine/pi-events";
import { DelegationRow, ReportRow } from "./subagent-messages";
import {
  SubagentRowView,
  subagentDetails,
  subagentLabel,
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
        repo ? String(args.repo).replace(/^\d+:/, "") : subagentLabel(id, name)
      }
      details={subagentDetails(subagent)}
      summary={task}
      status={status}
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
          <SubagentTranscript run={subagent} running={status === "Running"} />
          {status === "Failed" && output?.trim() && (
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

export type SubagentItem = ToolActivity | SubagentReport;

/** `nested` lists a stack lead's subagents, which run inside the call and never delegate. */
export function SubagentGroup({
  items,
  nested = false,
}: {
  items: SubagentItem[];
  nested?: boolean;
}) {
  const repos = items.every((item) =>
    item.kind === "tool" ? item.name === "repo_work" : Boolean(item.run.repo),
  );
  const title = repos ? "Repository work" : "Subagents";
  const Icon = repos ? FolderGit2 : Bot;
  return (
    <div className="min-w-0 space-y-1.5 border-l-2 border-primary/40 pl-2.5 text-xs">
      <p
        aria-hidden="true"
        className="flex items-center gap-2 px-2 font-medium text-primary"
      >
        <Icon aria-hidden="true" className="size-3.5" />
        {title}
      </p>
      <ul
        aria-label={title}
        className="divide-y divide-border border-y border-border"
      >
        {items.map((item) => (
          <li key={item.id}>
            {item.kind === "subagent-report" ? (
              <ReportRow item={item} />
            ) : !nested &&
              (item.delegation ||
                (item.name !== "repo_work" &&
                  !item.subagent?.transcript.length)) ? (
              <DelegationRow item={item} />
            ) : (
              <SubagentRow item={item} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
