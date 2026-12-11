import { Bot, ChevronRight, FolderGit2 } from "lucide-react";
import { useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ExtendingText } from "@/components/ui/extending-text";
import type { LiveSubagent, SubagentStatus } from "../engine/pi-events";
import { Markdown } from "./lazy-markdown";
import { subagentLabel } from "./subagent-row";
import { SubagentTranscript } from "./subagent-transcript";
import { RunningDuration } from "./tool-runtime";

const labels = {
  Queued: "Queued",
  "Timed out": "Timed out",
  Running: "Working",
  Waiting: "Asked a question",
  Finished: "Finished",
  Failed: "Failed",
  Stopped: "Stopped",
} satisfies Record<SubagentStatus, string>;

function summary(subagents: LiveSubagent[]) {
  const count = (status: SubagentStatus) =>
    subagents.filter((item) => item.status === status).length;
  const working = count("Running");
  const waiting = count("Waiting");
  const queued = count("Queued");
  return [
    queued && `${queued} queued`,
    working && `${working} working`,
    waiting && `${waiting} waiting for an answer`,
    !working && !waiting && !queued && "All reported",
  ]
    .filter(Boolean)
    .join(" · ");
}

function SubagentStatusRow({ item }: { item: LiveSubagent }) {
  const label = item.repo ?? subagentLabel(item.id, item.name);
  const working = item.status === "Running";
  const failed =
    item.status === "Failed" ||
    item.status === "Stopped" ||
    item.status === "Timed out";
  return (
    <Collapsible className="group/worker">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left hover:bg-muted/60 focus-visible:-outline-offset-2">
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full ${working ? "animate-pulse bg-primary motion-reduce:animate-none" : item.status === "Waiting" ? "bg-amber-500" : failed ? "bg-destructive" : "bg-muted-foreground"}`}
        />
        <ExtendingText className="font-medium">{label}</ExtendingText>
        <span className="min-w-0 shrink truncate text-muted-foreground">
          {item.model}
        </span>
        <span
          className={`ml-auto shrink-0 ${failed ? "text-destructive" : working ? "text-primary" : "text-muted-foreground"}`}
        >
          {labels[item.status]}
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
        {item.result && (
          <Markdown text={item.result} className="mb-2 leading-5" />
        )}
        <SubagentTranscript
          run={item}
          running={working || item.status === "Waiting"}
          scroll={false}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Live status of the subagents working for this conversation, above the composer. */
export function SubagentPanel({ subagents }: { subagents: LiveSubagent[] }) {
  const [open, setOpen] = useState(true);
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
        <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left focus-visible:-outline-offset-2">
          <Icon aria-hidden="true" className="size-3.5 text-primary" />
          <span className="font-medium text-primary">{title}</span>
          <span
            role="status"
            className="min-w-0 truncate text-muted-foreground"
          >
            {summary(subagents)}
          </span>
          <ChevronRight
            aria-hidden="true"
            className="ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/panel:rotate-90 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="divide-y divide-border border-t border-border">
            {subagents.map((item) => (
              <li key={item.id}>
                <SubagentStatusRow item={item} />
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}
