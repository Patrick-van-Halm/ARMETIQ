import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ExtendingText } from "@/components/ui/extending-text";
import type { SubagentRun } from "../engine/pi-events";
import { formatEffort } from "../engine/pi-workspace-state";
import { modelText } from "./agent-flow-view";

const compactTokens = new Intl.NumberFormat(undefined, { notation: "compact" });
const speedLabels = {
  default: "Normal",
  fast: "Fast",
  ultrafast: "Ultrafast",
} satisfies Record<NonNullable<SubagentRun["speed"]>, string>;

export function subagentLabel(id: string | null | undefined, name?: string) {
  return id ? `Subagent ${id}${name ? `: ${name}` : ""}` : name || "Subagent";
}

/** A repo worker by its repo, a flow or profile case by its case name, others by number and name. */
export function workerLabel(
  run: Pick<SubagentRun, "id" | "name" | "repo" | "flow" | "caseName">,
) {
  return (
    run.repo ??
    run.flow?.name ??
    run.caseName ??
    subagentLabel(run.id, run.name)
  );
}

/** A case worker's task title, when it adds something to the case-name label. */
export function caseTaskTitle(
  run: Pick<SubagentRun, "name" | "repo" | "flow" | "caseName"> | undefined,
) {
  if (!run || run.repo) return undefined;
  const label = run.flow?.name ?? run.caseName;
  return label && run.name && run.name !== label ? run.name : undefined;
}

/** `task` is the summary line already shown, so a title it starts with is left out. */
export function subagentDetails(run: SubagentRun | undefined, task = "") {
  const title = caseTaskTitle(run);
  return [
    title && !task.startsWith(title) && title,
    run && modelText(run),
    run?.effort && `${formatEffort(run.effort)} effort`,
    run?.speed && `${speedLabels[run.speed]} speed`,
    run?.tokens !== undefined && `${compactTokens.format(run.tokens)} tokens`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One subagent line: who, what, its state, and the details behind a disclosure. */
export function SubagentRowView({
  label,
  details,
  summary,
  status,
  tone,
  runtime,
  children,
}: {
  label: string;
  details: string;
  summary: string;
  status: string;
  tone: "active" | "error" | "muted";
  runtime?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Collapsible className="group/subagent">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-left hover:bg-muted/60 focus-visible:-outline-offset-2">
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <ExtendingText className="max-w-full shrink-0 font-medium">
              {label}
            </ExtendingText>
            {details && (
              <ExtendingText className="text-muted-foreground tabular-nums">
                {details}
              </ExtendingText>
            )}
          </span>
          {summary && (
            <span className="block truncate text-muted-foreground">
              {summary}
            </span>
          )}
        </span>
        <span
          className={`shrink-0 ${tone === "error" ? "text-destructive" : tone === "active" ? "text-primary" : "text-muted-foreground"}`}
        >
          {status}
        </span>
        {runtime}
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/subagent:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-2 px-2 pb-3">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}
