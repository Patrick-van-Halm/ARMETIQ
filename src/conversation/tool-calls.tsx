import { Ban, Check, ChevronRight, LoaderCircle, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ExtendingText } from "@/components/ui/extending-text";
import { displayPath } from "../display-path";
import type { ToolActivity } from "../engine/pi-events";
import { SubagentRow } from "./subagent-group";
import { ToolRuntime } from "./tool-runtime";
import { CopyConversationText } from "./transcript-message";

const summaryClass =
  "flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

function toolTarget({ args }: ToolActivity) {
  const target = [
    args?.command,
    args?.path,
    args?.file_path,
    args?.pattern,
    args?.query,
    args?.repo,
    args?.url,
    args?.task,
  ].find(
    (value): value is string => typeof value === "string" && !!value.trim(),
  );
  return target && displayPath(target);
}

function StatusIcon({ status }: { status: ToolActivity["status"] }) {
  const className = "size-3.5 shrink-0";
  if (status === "Running")
    return (
      <LoaderCircle
        aria-hidden="true"
        className={`${className} animate-spin text-primary motion-reduce:animate-none`}
      />
    );
  if (status === "Failed")
    return <X aria-hidden="true" className={`${className} text-destructive`} />;
  if (status === "Interrupted")
    return (
      <Ban
        aria-hidden="true"
        className={`${className} text-muted-foreground`}
      />
    );
  return (
    <Check
      aria-hidden="true"
      className={`${className} text-muted-foreground`}
    />
  );
}

function ToolCall({
  item,
  expanded,
}: {
  item: ToolActivity;
  expanded: boolean;
}) {
  const { args, name, output, status } = item;
  const target = toolTarget(item);
  const hasOutput = Boolean(output?.trim());
  return (
    <Collapsible className="group/tool min-w-0" defaultOpen={expanded}>
      <CollapsibleTrigger className={summaryClass}>
        <StatusIcon status={status} />
        <ExtendingText className="max-w-[50%] font-medium">
          {name}
        </ExtendingText>
        <ExtendingText className="flex-1 font-mono text-muted-foreground">
          {target}
        </ExtendingText>
        <span
          className={`shrink-0 ${status === "Failed" ? "text-destructive" : "text-muted-foreground"}`}
        >
          {status}
        </span>
        <ToolRuntime item={item} />
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/tool:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-3 px-3 pt-1 pb-3 pl-8.5">
          {args && Object.keys(args).length > 0 && (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">Input</p>
              <pre className="max-h-40 overflow-auto rounded-md bg-muted/60 p-2.5 font-mono whitespace-pre-wrap wrap-anywhere">
                {JSON.stringify(args, null, 2)}
              </pre>
            </div>
          )}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <p className="font-medium text-muted-foreground">Output</p>
              {output?.trim() && (
                <CopyConversationText text={() => output} label="Copy output" />
              )}
            </div>
            {hasOutput ? (
              <pre className="max-h-64 overflow-auto rounded-md bg-muted/60 p-2.5 font-mono whitespace-pre-wrap wrap-anywhere">
                {output}
              </pre>
            ) : (
              <p className="text-muted-foreground">
                {status === "Running"
                  ? "Waiting for output…"
                  : "No output available."}
              </p>
            )}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ToolEntry({
  item,
  expanded,
}: {
  item: ToolActivity;
  expanded: boolean;
}) {
  return (
    <li className="min-w-0">
      {item.name === "subagent" ? (
        <SubagentRow item={item} />
      ) : (
        <ToolCall item={item} expanded={expanded} />
      )}
      {item.children?.length ? (
        <ul
          aria-label={`Calls made by ${item.name}`}
          className="mb-2 ml-4 min-w-0 divide-y divide-border border-l border-border pl-1"
        >
          {item.children.map((child) => (
            <ToolEntry key={child.id} item={child} expanded={expanded} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Returns the most recent running call, preferring the deepest nested one. */
function activeCall(items: ToolActivity[]): ToolActivity | undefined {
  const item = [...items].reverse().find(({ status }) => status === "Running");
  return item && (activeCall(item.children ?? []) ?? item);
}

function flattenCalls(items: ToolActivity[]): ToolActivity[] {
  return items.flatMap((item) => [item, ...flattenCalls(item.children ?? [])]);
}

function isFailure({ status, checkExit }: ToolActivity) {
  return status === "Failed" || (checkExit !== undefined && checkExit !== 0);
}

/** Failed calls only, with each run of skipped calls summarized as one row. */
function FailureList({
  calls,
  onShowAll,
}: {
  calls: ToolActivity[];
  onShowAll: () => void;
}) {
  const rows: { skipped: number; failure?: ToolActivity }[] = [];
  let skipped = 0;
  for (const call of calls) {
    if (!isFailure(call)) {
      skipped++;
      continue;
    }
    rows.push({ skipped, failure: call });
    skipped = 0;
  }
  if (skipped) rows.push({ skipped });
  return (
    <ul
      aria-label="Failed tool calls"
      className="divide-y divide-border border-t border-border"
    >
      {rows.flatMap(({ skipped, failure }, index) => [
        skipped > 0 && (
          <li key={`skipped-${failure?.id ?? index}`}>
            <button
              type="button"
              className={`${summaryClass} text-muted-foreground`}
              onClick={onShowAll}
            >
              <span className="size-3.5 shrink-0" aria-hidden="true" />
              {skipped} {skipped === 1 ? "tool call" : "tool calls"}{" "}
              {failure ? "prior" : "after"}
            </button>
          </li>
        ),
        failure && (
          <li key={failure.id} className="min-w-0">
            {failure.name === "subagent" ? (
              <SubagentRow item={failure} />
            ) : (
              <ToolCall item={failure} expanded />
            )}
          </li>
        ),
      ])}
    </ul>
  );
}

export function ToolGroup({
  items,
  defaultOpen = false,
}: {
  items: ToolActivity[];
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [failuresOnly, setFailuresOnly] = useState(false);
  if (items.length === 0) return null;
  const running = items.filter(({ status }) => status === "Running").length;
  const active = activeCall(items);
  const activeTarget = active && toolTarget(active);
  const calls = flattenCalls(items);
  const failed = calls.filter(isFailure).length;
  const interrupted = calls.filter(
    ({ status }) => status === "Interrupted",
  ).length;
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setFailuresOnly(false);
      }}
      className="group/batch min-w-0 overflow-hidden rounded-lg border border-border bg-card text-xs"
    >
      <CollapsibleTrigger className={`${summaryClass} flex-wrap`}>
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/batch:rotate-90 motion-reduce:transition-none"
        />
        <span className="shrink-0 font-medium">
          {items.length} {items.length === 1 ? "tool call" : "tool calls"}
        </span>
        <span
          className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground"
          aria-live="polite"
        >
          {active && (
            <>
              <StatusIcon status="Running" />
              <span className="shrink-0">{active.name}</span>
              {activeTarget && (
                <ExtendingText className="font-mono">
                  {activeTarget}
                </ExtendingText>
              )}
            </>
          )}
        </span>
        {running > 1 && (
          <span className="text-muted-foreground">{running} running</span>
        )}
        {failed > 0 && (
          <span className="text-destructive">{failed} failed</span>
        )}
        {interrupted > 0 && (
          <span className="text-muted-foreground">
            {interrupted} interrupted
          </span>
        )}
      </CollapsibleTrigger>
      {failed > 0 && !failuresOnly && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="ml-2 mb-1 text-destructive"
          onClick={() => {
            setOpen(true);
            setFailuresOnly(true);
          }}
        >
          {failed === 1 ? "Show failure" : "Show failures"}
        </Button>
      )}
      <CollapsibleContent>
        {failuresOnly ? (
          <FailureList calls={calls} onShowAll={() => setFailuresOnly(false)} />
        ) : (
          <ul
            aria-label="Tool calls"
            className="divide-y divide-border border-t border-border"
          >
            {items.map((item) => (
              <ToolEntry key={item.id} item={item} expanded={defaultOpen} />
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
