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

const compactTokens = new Intl.NumberFormat(undefined, { notation: "compact" });
const speedLabels = {
  default: "Normal",
  fast: "Fast",
  ultrafast: "Ultrafast",
} satisfies Record<NonNullable<SubagentRun["speed"]>, string>;

export function subagentLabel(id: string | null | undefined, name?: string) {
  return id ? `Subagent ${id}${name ? `: ${name}` : ""}` : name || "Subagent";
}

export function subagentDetails(run: SubagentRun | undefined) {
  return [
    run?.model,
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
