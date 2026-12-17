import { Bot, ChevronRight, FolderGit2, Users, Workflow } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { SubagentStatus } from "../engine/pi-events";
import { isStackReportPending } from "../engine/stack-execution";
import {
  currentStage,
  flowSections,
  quotaWaitText,
  reviewsText,
  stageLabel,
} from "./agent-flow-view";
import { byRepository, RepositoryGroupRow } from "./repository-group-row";
import type { ExecutionRow } from "./stack-tool-execution";
import {
  attention,
  blocked,
  type DraftNext,
  SubagentStatusRow,
} from "./subagent-status-row";

function summary(subagents: ExecutionRow[], repos: boolean) {
  const quota = subagents.filter((item) => quotaWaitText(item)).length;
  const count = (status: SubagentStatus) =>
    subagents.filter((item) => item.status === status && !quotaWaitText(item))
      .length;
  const pending = subagents.filter(isStackReportPending).length;
  const failures = subagents.filter((item) => blocked(item.status)).length;
  const parts = [
    [count("Queued"), "queued"],
    [count("Running"), "working"],
    [pending, "reports pending"],
    [count("Waiting"), "waiting for an answer"],
    [quota, "waiting for quota reset"],
    [failures, "blocked or stopped"],
  ].flatMap(([total, text]) => (total ? [`${total} ${text}`] : []));
  if (parts.length) return parts.join(" · ");
  if (!repos) return "All reported";
  const members = byRepository(subagents).length;
  return members > 1
    ? `Work finished in ${members} repositories`
    : "Work finished";
}

const sectionTitle = ({
  agent,
  stage,
  stages,
}: {
  agent?: string;
  stage: number | undefined;
  stages: number | undefined;
}) =>
  agent
    ? `${agent} → Orchestrator`
    : stage === undefined
      ? "Helpers"
      : stageLabel(stage, stages ?? 1);

/** Execution and recorded outcomes for this conversation, above the composer. */
export function SubagentPanel({
  subagents,
  onDraftNext,
}: {
  subagents: ExecutionRow[];
  onDraftNext?: DraftNext | undefined;
}) {
  // Open while work needs attention; collapse once everything has finished.
  const done = subagents.every((item) => attention(item) === 5);
  const [open, setOpen] = useState(!done);
  const [wasDone, setWasDone] = useState(done);
  if (done !== wasDone) {
    setWasDone(done);
    setOpen(!done);
  }
  const waiting = subagents.find(
    (item) => item.status === "Waiting" && !quotaWaitText(item),
  );
  const waitingRow = useRef<HTMLLIElement>(null);
  if (!subagents.length) return null;
  const repos = subagents.every((item) => item.repo);
  const flow = subagents.some((item) => item.flow);
  const team = !flow && !repos && subagents.some((item) => item.caseName);
  const title = flow
    ? "Agent flow"
    : repos
      ? "Repository work"
      : team
        ? "Agent team"
        : "Subagents";
  const Icon = flow ? Workflow : repos ? FolderGit2 : team ? Users : Bot;
  const stage = flow ? currentStage(subagents.map((item) => item.flow)) : "";
  const sections = flowSections(subagents, (item) => item);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="group/panel mb-2 max-h-[45dvh] overflow-auto rounded-lg border border-border bg-card text-xs"
    >
      <section aria-label={title}>
        <CollapsibleTrigger className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-left focus-visible:-outline-offset-2">
          <Icon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
          <span className="shrink-0 font-medium text-primary">{title}</span>
          <span
            role="status"
            className={`min-w-0 truncate text-muted-foreground ${repos ? "ml-auto" : ""}`}
          >
            {[stage, summary(subagents, repos)].filter(Boolean).join(" · ")}
          </span>
          <ChevronRight
            aria-hidden="true"
            className={`${repos ? "" : "ml-auto"} size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/panel:rotate-90 motion-reduce:transition-none`}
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
          {sections.map((section) => (
            <ul
              key={section.key}
              aria-label={flow ? sectionTitle(section) : undefined}
              className="divide-y divide-border border-t border-border"
            >
              {flow && (
                <li
                  aria-hidden="true"
                  className="bg-muted/40 px-3 py-1 font-medium text-muted-foreground"
                >
                  {sectionTitle(section)}
                </li>
              )}
              {repos
                ? byRepository(section.rows).map(([key, rows]) => (
                    <li
                      key={key}
                      ref={
                        rows.some(({ id }) => id === waiting?.id)
                          ? waitingRow
                          : undefined
                      }
                    >
                      <RepositoryGroupRow
                        rows={rows}
                        onDraftNext={onDraftNext}
                      />
                    </li>
                  ))
                : section.rows.map((item) => (
                    <li
                      key={item.id}
                      ref={item.id === waiting?.id ? waitingRow : undefined}
                    >
                      <SubagentStatusRow
                        item={item}
                        reviews={reviewsText(item, subagents)}
                        onDraftNext={onDraftNext}
                      />
                    </li>
                  ))}
            </ul>
          ))}
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
