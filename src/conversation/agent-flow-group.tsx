import { Workflow } from "lucide-react";
import { useMemo } from "react";
import type { SubagentReport } from "../engine/pi-events";
import {
  flowSections,
  handoffText,
  reviewsText,
  stageLabel,
} from "./agent-flow-view";
import { groupWorkers } from "./subagent-grouping";
import { ReportRow } from "./subagent-messages";

function summarize(reports: SubagentReport[]) {
  const finished = reports.filter(({ status }) => status === "Finished").length;
  const waiting = reports.filter(({ status }) => status === "Waiting").length;
  const failed = reports.length - finished - waiting;
  const parts = [
    finished && `${finished} finished`,
    waiting && `${waiting} asked a question`,
    failed && `${failed} failed or stopped`,
  ].filter(Boolean);
  return `${reports.length} case${reports.length === 1 ? "" : "s"} · ${parts.join(", ")}`;
}

/** One agent flow handoff: each stage's case reports in order, then what happens next. */
export function AgentFlowGroup({ reports }: { reports: SubagentReport[] }) {
  const latest = useMemo(
    () =>
      groupWorkers(reports).flatMap(({ latest }) =>
        latest.kind === "subagent-report" ? [latest] : [],
      ),
    [reports],
  );
  const sections = flowSections(latest, ({ run }) => run);
  const flows = latest.flatMap(({ run }) => (run.flow ? [run.flow] : []));
  const handoff = flows.find((flow) => flow.handoff)?.handoff;
  const agent = flows[0]?.agent;
  const total = flows[0]?.stages ?? 1;
  const reached = Math.max(0, ...flows.map(({ stage }) => stage));
  const skipped =
    !agent && handoff === "interrupted"
      ? Array.from({ length: total - reached }, (_, i) => reached + i + 1)
      : [];
  const summary = summarize(latest);
  return (
    <section
      aria-label={`Agent flow: ${summary}`}
      className="min-w-0 space-y-1.5 border-l-2 border-primary/40 pl-2.5 text-xs"
    >
      <p className="flex min-w-0 items-center gap-2 px-2 font-medium">
        <Workflow
          aria-hidden="true"
          className="size-3.5 shrink-0 text-primary"
        />
        <span className="truncate text-primary">
          {agent ? `${agent} route` : "Agent flow"}
        </span>
        <span className="min-w-0 truncate font-normal text-muted-foreground">
          {summary}
        </span>
      </p>
      {sections.map((section) => (
        <div key={section.key} className="space-y-0.5">
          {!agent && (
            <p className="px-2 pt-1 font-medium text-muted-foreground">
              {section.stage === undefined
                ? "Helpers"
                : stageLabel(section.stage, section.stages ?? 1)}
            </p>
          )}
          <ul className="divide-y divide-border border-y border-border">
            {section.rows.map((item) => (
              <li key={item.id}>
                <ReportRow
                  item={item}
                  reviews={reviewsText(
                    item.run,
                    latest.map(({ run }) => run),
                  )}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
      {skipped.map((stage) => (
        <p key={stage} className="px-2 pt-1 text-muted-foreground">
          <span className="font-medium">{stageLabel(stage, total)}</span> · Not
          run
        </p>
      ))}
      {handoff && (
        <p
          role="status"
          className={`px-2 pt-1 ${handoff === "interrupted" ? "text-destructive" : "text-muted-foreground"}`}
        >
          {agent
            ? handoff === "finished"
              ? "Results returned to the orchestrator."
              : "Route interrupted. The orchestrator received the report."
            : handoffText[handoff]}
        </p>
      )}
    </section>
  );
}
