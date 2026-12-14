import { ChevronRight } from "lucide-react";
import { ExtendingText } from "../components/ui/extending-text";
import { displayPath } from "../display-path";
import type { ToolActivity } from "../engine/pi-events";
import {
  type CheckGroup,
  checkCommand,
  checkVerdict,
  groupChecks,
} from "./reply-check-groups";
import { ToolRuntime } from "./tool-runtime";

export { checkVerdict };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function verdictClass(verdict: string, laterEdit: boolean) {
  if (verdict === "Failed") return "text-destructive";
  if (verdict === "Passed" && !laterEdit) return "text-success";
  return "text-muted-foreground";
}

function RunDetails({
  item,
  root,
}: {
  item: ToolActivity;
  root: string | undefined;
}) {
  return (
    <div className="space-y-1 py-1">
      <p className="wrap-anywhere text-muted-foreground">
        {item.stackRepo && `${item.stackRepo} · `}
        {item.endedAt
          ? new Date(item.endedAt).toLocaleString()
          : "End time unavailable"}{" "}
        · Applies to this run only, not necessarily the current files.
      </p>
      <p className="wrap-anywhere text-muted-foreground">
        Folder: {root ? displayPath(root) : "Checkout not recorded"}
      </p>
      <pre className="max-h-64 overflow-auto rounded-md bg-muted/60 p-2 whitespace-pre-wrap wrap-anywhere">
        {checkCommand(item)}
        {"\n"}
        {item.output?.trim() || "No output recorded."}
      </pre>
    </div>
  );
}

function Status({ item, lastEdit }: { item: ToolActivity; lastEdit: number }) {
  const laterEdit = item.endedAt !== undefined && lastEdit > item.endedAt;
  return (
    <>
      <span className={verdictClass(checkVerdict(item), laterEdit)}>
        {checkVerdict(item)}
      </span>
      {laterEdit && <span className="text-warning">Edited afterward</span>}
    </>
  );
}

const summaryClass =
  "flex min-h-8 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-2 hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none [&::-webkit-details-marker]:hidden";

function Chevron({ name }: { name: string }) {
  return (
    <ChevronRight
      aria-hidden="true"
      className={`size-3.5 shrink-0 text-muted-foreground ${name}`}
    />
  );
}

function GroupRow({
  group,
  root,
  lastEdit,
}: {
  group: CheckGroup;
  root: string | undefined;
  lastEdit: number;
}) {
  const earlier = group.runs.slice(0, -1).reverse();
  return (
    <details className="group/check">
      <summary className={summaryClass}>
        <Chevron name="group-open/check:rotate-90" />
        <Status item={group.last} lastEdit={lastEdit} />
        <ExtendingText className="min-w-0 flex-1 basis-32 font-mono">
          {group.command}
        </ExtendingText>
        {group.runs.length > 1 && (
          <span className="text-muted-foreground tabular-nums">
            ×{group.runs.length}
          </span>
        )}
        <ToolRuntime item={group.last} />
      </summary>
      <div className="pl-5">
        <RunDetails item={group.last} root={root} />
        {earlier.length > 0 && (
          <details className="group/earlier">
            <summary className={summaryClass}>
              <Chevron name="group-open/earlier:rotate-90" />
              <span className="text-muted-foreground">
                Earlier runs ({earlier.length})
              </span>
            </summary>
            <div className="space-y-1 pl-5">
              {earlier.map((item) => (
                <details key={item.id} className="group/run">
                  <summary className={summaryClass}>
                    <Chevron name="group-open/run:rotate-90" />
                    <Status item={item} lastEdit={lastEdit} />
                    <ToolRuntime item={item} />
                  </summary>
                  <div className="pl-5">
                    <RunDetails item={item} root={root} />
                  </div>
                </details>
              ))}
            </div>
          </details>
        )}
      </div>
    </details>
  );
}

export function ReplyChecks({
  checks,
  root,
  lastEdit,
  edited,
}: {
  checks: ToolActivity[];
  root: string | undefined;
  lastEdit: number;
  edited: boolean;
}) {
  if (!checks.length)
    return edited ? (
      <p className="text-xs text-muted-foreground">
        No check recorded in this reply.
      </p>
    ) : null;
  const groups = groupChecks(checks);
  const newest = checks[checks.length - 1];
  const latest = newest ? checkVerdict(newest).toLowerCase() : "unavailable";
  return (
    <section
      aria-label="Checks in this reply"
      className="border-t border-border pt-2 text-xs"
    >
      <details className="group/checks">
        <summary className={summaryClass}>
          <Chevron name="group-open/checks:rotate-90" />
          <h3 className="text-sm font-semibold">Checks</h3>
          <span className="text-muted-foreground">
            · {plural(checks.length, "run")} of{" "}
            {plural(groups.length, "command")} · last: {latest}
          </span>
        </summary>
        <div className="space-y-1 pl-5">
          {groups.map((group) => (
            <GroupRow
              key={group.command}
              group={group}
              root={root}
              lastEdit={lastEdit}
            />
          ))}
        </div>
      </details>
    </section>
  );
}
