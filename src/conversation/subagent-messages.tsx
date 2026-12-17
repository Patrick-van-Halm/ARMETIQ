import type { SubagentReport, ToolActivity } from "../engine/pi-events";
import { flowReportText, type Reviews } from "./agent-flow-view";
import { Markdown } from "./lazy-markdown";
import { formatDuration } from "./reply-stats";
import {
  SubagentRowView,
  subagentDetails,
  subagentLabel,
  workerLabel,
} from "./subagent-row";
import { SubagentTranscript } from "./subagent-transcript";

const actions = {
  started: "Started",
  answered: "Answered",
  "followed-up": "Followed up",
} satisfies Record<NonNullable<ToolActivity["delegation"]>, string>;
const outcomes = {
  Waiting: "Asks a question",
  Finished: "Finished",
  Failed: "Failed",
  Stopped: "Stopped",
  "Timed out": "Timed out",
} satisfies Record<SubagentReport["status"], string>;

// The one-line summary is plain text, so code and bold markers would show literally.
const firstLine = (text: string) =>
  (text.trim().split("\n")[0] ?? "").replace(/`|\*\*/g, "");

/** The orchestrator starting, answering or following up with a subagent or repo worker. */
export function DelegationRow({ item }: { item: ToolActivity }) {
  const { subagent, status } = item;
  const id =
    subagent?.id ?? (typeof item.args?.id === "string" ? item.args.id : null);
  const prompt = item.args?.task ?? item.args?.prompt;
  const task = typeof prompt === "string" ? prompt.trim() : "";
  const failed = status === "Failed";
  // Until the model names it, a worker's name is the task's first line, shown below.
  const name =
    subagent?.name && !task.startsWith(subagent.name)
      ? subagent.name
      : undefined;
  return (
    <SubagentRowView
      label={
        subagent?.repo ??
        (subagent?.caseName ? workerLabel(subagent) : subagentLabel(id, name))
      }
      details={subagentDetails(subagent, task)}
      summary={task}
      status={
        failed
          ? "Failed"
          : status === "Running"
            ? "Sending…"
            : item.name === "repo_work" && item.delegation === "started"
              ? "Returned before report"
              : actions[item.delegation ?? "started"]
      }
      tone={failed ? "error" : status === "Running" ? "active" : "muted"}
    >
      {task && <Markdown text={task} className="leading-5" />}
      {failed && item.output && (
        <p className="whitespace-pre-wrap wrap-anywhere text-destructive">
          {item.output}
        </p>
      )}
    </SubagentRowView>
  );
}

/** A subagent reporting back: its answer, its question, or why it stopped. */
export function ReportRow({
  item,
  reviews,
}: {
  item: SubagentReport;
  /** What a flow validator reviews; the provider detail shows when expanded. */
  reviews?: Reviews | undefined;
}) {
  const { run, status, durationMs } = item;
  const text = flowReportText(run, item.text);
  const failed =
    status === "Failed" || status === "Stopped" || status === "Timed out";
  return (
    <SubagentRowView
      label={workerLabel(run)}
      details={[reviews?.summary, subagentDetails(run)]
        .filter(Boolean)
        .join(" · ")}
      summary={firstLine(text)}
      status={outcomes[status]}
      tone={failed ? "error" : status === "Waiting" ? "active" : "muted"}
      runtime={
        durationMs !== undefined && (
          <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
            <span className="sr-only">Elapsed time: </span>
            {formatDuration(durationMs)}
          </span>
        )
      }
    >
      {reviews && (
        <p className="wrap-anywhere text-muted-foreground">{reviews.detail}</p>
      )}
      {/* Repository reports can add verified PR evidence not present in the transcript. */}
      {run.repo || !run.transcript.length ? (
        failed ? (
          <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">
            {text}
          </p>
        ) : (
          <Markdown text={text} className="leading-5" />
        )
      ) : null}
      {run.transcript.length > 0 ? (
        <SubagentTranscript run={run} running={status === "Waiting"} />
      ) : null}
    </SubagentRowView>
  );
}
