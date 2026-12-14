import { ChevronRight } from "lucide-react";
import { Button } from "../components/ui/button";
import { ExtendingText } from "../components/ui/extending-text";
import type { ActivityFilter, analyzeActivity } from "./run-telemetry-activity";
import {
  formatCost,
  formatDuration,
  formatTokens,
  summarize,
  type TraceGroup,
} from "./trace-runs";

type Activity = ReturnType<typeof analyzeActivity>;

const percent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 1,
});

export function TelemetrySummary({
  groups,
  activity,
  sessions,
  onFilter,
}: {
  groups: readonly TraceGroup[];
  activity: Activity;
  sessions: number;
  onFilter: (filter: ActivityFilter) => void;
}) {
  const { usage, runs, firstVisibleTextMs, durationMs, tools, failedTools } =
    summarize(groups);
  const { completed, error, aborted, running } = activity.runStatus;
  const finished = completed + error;
  const statusNote = [
    aborted ? `${aborted} stopped` : undefined,
    running ? `${running} running` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const stats = [
    ["Runs", runs, statusNote],
    [
      "Run failure rate",
      finished ? percent.format(error / finished) : "—",
      finished ? `${error} of ${finished} completed or failed` : undefined,
    ],
    ["Model attempts", activity.modelAttempts],
    ["Tool calls", tools, failedTools ? `${failedTools} failed` : undefined],
    [
      "Median first visible text",
      firstVisibleTextMs === undefined
        ? "—"
        : formatDuration(firstVisibleTextMs),
    ],
    [
      "Median run time",
      durationMs === undefined ? "—" : formatDuration(durationMs),
    ],
    [
      "Tokens in / out",
      usage.input === undefined && usage.output === undefined
        ? "—"
        : `${usage.input === undefined ? "—" : formatTokens(usage.input)} / ${usage.output === undefined ? "—" : formatTokens(usage.output)}`,
      usage.cacheRead
        ? `${formatTokens(usage.cacheRead)} cache reads`
        : undefined,
    ],
    ["Reported cost", usage.cost === undefined ? "—" : formatCost(usage.cost)],
  ] as const;

  const breakdowns = [
    ["Models", "model", "attempts", activity.models],
    ["Tools", "tool", "calls", activity.tools],
    ["Failure reasons", "reason", "entries", activity.reasons],
  ] as const;

  return (
    <section aria-label="Recorded activity summary" className="space-y-2">
      <h3 className="text-sm font-semibold">
        Recorded activity · {sessions} {sessions === 1 ? "session" : "sessions"}
      </h3>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-x-4 gap-y-2">
        {stats.map(([label, value, note]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-sm font-semibold tabular-nums">{value}</dd>
            {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        Timings, token counts, and cost use only reported values; — means not
        available. Filters below change the timeline, not these totals or the
        JSON export.
      </p>
      <details className="group border-t border-border">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-xs py-2 text-sm font-medium hover:text-primary focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-4 group-open:rotate-90"
          />
          Activity breakdown
        </summary>
        <p className="mb-2 text-xs text-muted-foreground">
          Select a row to see matching timeline entries. An entry can have more
          than one failure reason.
        </p>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-x-4 gap-y-2">
          {breakdowns.map(([label, kind, unit, rows]) => (
            <div key={kind} className="min-w-0">
              <h4 className="text-xs font-medium">{label}</h4>
              {rows.length ? (
                <ul>
                  {(kind === "reason" ? rows : rows.slice(0, 5)).map((row) => (
                    <li key={row.label}>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="w-full justify-between px-1 text-left font-normal"
                        aria-label={`${row.label}: ${row.count} ${unit}${row.failed ? `, ${row.failed} failed` : ""}. Filter timeline`}
                        onClick={() => onFilter({ kind, label: row.label })}
                      >
                        <ExtendingText>{row.label}</ExtendingText>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {row.count}
                          {row.failed > 0 && (
                            <span className="text-destructive">
                              {" "}
                              · {row.failed} failed
                            </span>
                          )}
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-2 text-xs text-muted-foreground">
                  None recorded
                </p>
              )}
              {kind !== "reason" && rows.length > 5 && (
                <p className="text-xs text-muted-foreground">
                  Top 5 of {rows.length}
                </p>
              )}
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
