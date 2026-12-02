import { Bot, ChevronRight } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { SubagentRun, ToolActivity } from "../engine/pi-events";
import { formatEffort } from "../engine/pi-workspace-state";
import { SubagentTranscript } from "./subagent-transcript";
import { ToolRuntime } from "./tool-runtime";

const compactTokens = new Intl.NumberFormat(undefined, { notation: "compact" });
const speedLabels = {
  default: "Normal",
  fast: "Fast",
  ultrafast: "Ultrafast",
} satisfies Record<NonNullable<SubagentRun["speed"]>, string>;

export function SubagentRow({ item }: { item: ToolActivity }) {
  const { args, output, status, subagent } = item;
  const id = subagent?.id ?? (typeof args?.id === "string" ? args.id : null);
  const label = id ? `Subagent ${id}` : "Subagent";
  const task = typeof args?.task === "string" ? args.task.trim() : "";
  const hasTranscript = Boolean(subagent?.transcript.length);
  return (
    <Collapsible className="group/subagent">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-left hover:bg-muted/60 focus-visible:-outline-offset-2">
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span
              className="max-w-full shrink-0 truncate font-medium"
              title={label}
            >
              {label}
            </span>
            {subagent?.model && (
              <span
                className="max-w-full truncate text-muted-foreground"
                title={subagent.model}
              >
                {subagent.model}
              </span>
            )}
            {subagent?.effort && (
              <span className="text-muted-foreground">
                {formatEffort(subagent.effort)} effort
              </span>
            )}
            {subagent?.speed && (
              <span className="text-muted-foreground">
                {speedLabels[subagent.speed]} speed
              </span>
            )}
            {subagent?.tokens !== undefined && (
              <span
                className="text-muted-foreground tabular-nums"
                title={`${subagent.tokens.toLocaleString()} total tokens across this subagent’s responses`}
              >
                {compactTokens.format(subagent.tokens)} tokens
              </span>
            )}
          </span>
          {task && (
            <span className="block truncate text-muted-foreground">{task}</span>
          )}
        </span>
        <span
          className={`shrink-0 ${status === "Failed" ? "text-destructive" : status === "Running" ? "text-primary" : "text-muted-foreground"}`}
        >
          {status}
        </span>
        <ToolRuntime item={item} />
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/subagent:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-2 px-2 pb-3">
          {subagent && hasTranscript ? (
            <SubagentTranscript run={subagent} running={status === "Running"} />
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
                    ? "Waiting for the subagent…"
                    : "No transcript available.")}
              </p>
            </>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function SubagentGroup({ items }: { items: ToolActivity[] }) {
  return (
    <div className="min-w-0 space-y-1.5 border-l-2 border-primary/40 pl-2.5 text-xs">
      <p
        aria-hidden="true"
        className="flex items-center gap-2 px-2 font-medium text-primary"
      >
        <Bot aria-hidden="true" className="size-3.5" />
        Subagents
      </p>
      <ul
        aria-label="Subagents"
        className="divide-y divide-border border-y border-border"
      >
        {items.map((item) => (
          <li key={item.id}>
            <SubagentRow item={item} />
          </li>
        ))}
      </ul>
    </div>
  );
}
