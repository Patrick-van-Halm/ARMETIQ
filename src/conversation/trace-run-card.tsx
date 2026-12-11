import {
  CircleCheck,
  CircleDot,
  CircleSlash,
  CircleX,
  LoaderCircle,
  type LucideIcon,
  Sparkles,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { ExtendingText } from "../components/ui/extending-text";
import { HoverCard } from "../components/ui/hover-card";
import type { TraceEvent } from "../engine/run-trace";
import {
  ago,
  endOf,
  formatCost,
  formatDuration,
  formatMeta,
  formatTokens,
  groupUsage,
  type TraceGroup,
} from "./trace-runs";

const statusMeta = {
  running: {
    label: "Running",
    icon: LoaderCircle,
    tone: "text-muted-foreground motion-safe:animate-spin",
  },
  completed: { label: "Completed", icon: CircleCheck, tone: "text-success" },
  error: { label: "Failed", icon: CircleX, tone: "text-destructive" },
  aborted: {
    label: "Stopped",
    icon: CircleSlash,
    tone: "text-muted-foreground",
  },
} satisfies Record<
  TraceEvent["status"],
  { label: string; icon: LucideIcon; tone: string }
>;

const kindIcon = {
  run: CircleDot,
  model: Sparkles,
  tool: Wrench,
  worker: Wrench,
  lifecycle: CircleDot,
  error: TriangleAlert,
} satisfies Record<TraceEvent["kind"], LucideIcon>;

const when = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

function percent(part: number, whole: number) {
  return Math.min(100, Math.max(0, (part / whole) * 100));
}

function barTone(event: TraceEvent) {
  if (event.status === "error") return "bg-destructive";
  if (event.kind === "model") return "bg-primary";
  return "bg-muted-foreground/60";
}

function stepDetails(event: TraceEvent) {
  const details: string[] = [];
  if (event.durationMs !== undefined && event.status !== "completed")
    details.push(statusMeta[event.status].label);
  if (event.provider) details.push(event.provider);
  if (event.firstVisibleTextMs !== undefined)
    details.push(
      `first visible text ${formatDuration(event.firstVisibleTextMs)}`,
    );
  else if (event.firstTextMs !== undefined)
    details.push(`first text (legacy) ${formatDuration(event.firstTextMs)}`);
  const { input, output, cacheRead, cacheWrite, cost } = event.usage ?? {};
  if (input !== undefined) details.push(`${formatTokens(input)} in`);
  if (output !== undefined) details.push(`${formatTokens(output)} out`);
  if (cacheRead) details.push(`${formatTokens(cacheRead)} cached`);
  if (cacheWrite) details.push(`${formatTokens(cacheWrite)} cache written`);
  if (cost) details.push(formatCost(cost));
  details.push(...formatMeta(event.meta));
  return details.join(" · ");
}

function Step({
  event,
  group,
  now,
}: {
  event: TraceEvent;
  group: TraceGroup;
  now: number;
}) {
  const offset = event.startedAt - group.startedAt;
  const left = percent(offset, group.spanMs);
  const span = event.durationMs !== undefined || event.status === "running";
  const width = Math.min(
    100 - left,
    Math.max(1, percent(endOf(event, now) - event.startedAt, group.spanMs)),
  );
  const firstTextMs = event.firstVisibleTextMs ?? event.firstTextMs;
  const firstText =
    firstTextMs === undefined
      ? undefined
      : percent(offset + firstTextMs, group.spanMs);
  const Icon = kindIcon[event.kind];
  const failed = event.status === "error";
  const details = stepDetails(event);
  return (
    <li className="grid grid-cols-[minmax(0,10rem)_minmax(3rem,1fr)_4.5rem] items-center gap-x-3 py-1 text-xs">
      <span className="flex min-w-0 items-center gap-1.5">
        <Icon
          aria-hidden="true"
          className={`size-3.5 shrink-0 ${failed ? "text-destructive" : "text-muted-foreground"}`}
        />
        <ExtendingText className={failed ? "text-destructive" : ""}>
          {event.name}
        </ExtendingText>
      </span>
      <span aria-hidden="true" className="relative h-2 rounded-full bg-muted">
        {span ? (
          <span
            className={`absolute inset-y-0 rounded-full ${barTone(event)} ${event.status === "running" ? "motion-safe:animate-pulse" : ""}`}
            style={{ left: `${left}%`, width: `${width}%` }}
          />
        ) : (
          <span
            className={`absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card ${barTone(event)}`}
            style={{ left: `${left}%` }}
          />
        )}
        {firstText !== undefined && (
          <span
            className="absolute -inset-y-0.5 w-0.5 rounded-full bg-foreground"
            style={{ left: `${firstText}%` }}
          />
        )}
      </span>
      <span
        className={`text-right tabular-nums ${failed ? "text-destructive" : "text-muted-foreground"}`}
      >
        {event.durationMs !== undefined
          ? formatDuration(event.durationMs)
          : event.status === "running"
            ? "Running"
            : `+${formatDuration(offset)}`}
      </span>
      {details && (
        <span className="col-span-3 pl-5 text-muted-foreground wrap-anywhere">
          {details}
        </span>
      )}
    </li>
  );
}

export function TraceRunCard({
  group,
  now,
  sessionLabel,
  onSelectSession,
}: {
  group: TraceGroup;
  now: number;
  sessionLabel?: string | undefined;
  onSelectSession?: (() => void) | undefined;
}) {
  const { run, steps } = group;
  const status =
    run?.status ??
    (steps.some(({ status }) => status === "error") ? "error" : "completed");
  const meta = statusMeta[status];
  const StatusIcon = run ? meta.icon : CircleDot;
  const usage = groupUsage([group]);
  const tools = steps.filter(({ kind }) => kind === "tool");
  const failedTools = tools.filter(({ status }) => status === "error").length;
  const stats = run
    ? [
        [
          "Total",
          run.durationMs === undefined
            ? "Running"
            : formatDuration(run.durationMs),
        ],
        [
          "First visible text",
          run.firstVisibleTextMs === undefined
            ? undefined
            : formatDuration(run.firstVisibleTextMs),
        ],
        [
          "First text (legacy)",
          run.firstTextMs === undefined
            ? undefined
            : formatDuration(run.firstTextMs),
        ],
        [
          "Tokens in",
          usage.input === undefined ? undefined : formatTokens(usage.input),
        ],
        [
          "Tokens out",
          usage.output === undefined ? undefined : formatTokens(usage.output),
        ],
        ["Cost", usage.cost ? formatCost(usage.cost) : undefined],
        [
          "Tools",
          tools.length
            ? `${tools.length}${failedTools ? ` (${failedTools} failed)` : ""}`
            : undefined,
        ],
      ]
    : [];
  const started = new Date(group.startedAt);
  return (
    <article className="rounded-lg border border-border bg-card p-4">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <StatusIcon
            aria-hidden="true"
            className={`size-4 shrink-0 ${run ? meta.tone : "text-muted-foreground"}`}
          />
          {run ? "Run" : "Session events"}
          {run && (
            <span
              className={`text-xs font-normal ${status === "error" ? "text-destructive" : "text-muted-foreground"}`}
            >
              {meta.label}
            </span>
          )}
        </h3>
        <HoverCard content={when.format(started)} align="end">
          <time
            className="text-xs text-muted-foreground tabular-nums"
            dateTime={started.toISOString()}
          >
            {ago(group.startedAt, now)}
          </time>
        </HoverCard>
      </header>
      {sessionLabel && onSelectSession && (
        <HoverCard content={`Show only ${sessionLabel}`}>
          <button
            type="button"
            className="mt-1 block max-w-full cursor-pointer truncate rounded-sm text-left text-xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            onClick={onSelectSession}
          >
            {sessionLabel}
          </button>
        </HoverCard>
      )}
      {stats.some(([, value]) => value !== undefined) && (
        <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
          {stats.map(
            ([label, value]) =>
              value !== undefined && (
                <div className="flex gap-1" key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-medium">{value}</dd>
                </div>
              ),
          )}
        </dl>
      )}
      {run?.meta && (
        <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">
          {formatMeta(run.meta).join(" · ")}
        </p>
      )}
      {steps.length ? (
        <ol aria-label="Steps" className="mt-3 border-t border-border pt-2">
          {steps.map((event) => (
            <Step key={event.id} event={event} group={group} now={now} />
          ))}
        </ol>
      ) : (
        <p className="mt-3 border-t border-border pt-2 text-xs text-muted-foreground">
          No model or tool activity recorded.
        </p>
      )}
    </article>
  );
}
