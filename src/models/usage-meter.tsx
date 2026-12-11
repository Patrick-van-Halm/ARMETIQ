import {
  formatPlan,
  formatWhen,
  tightestWindow,
  useProviderUsage,
} from "./provider-usage";

const radius = 7;
const circumference = 2 * Math.PI * radius;

/** Plan usage of the active provider as a ring; the details card grows out of it on hover or focus. */
export function UsageMeter({
  provider,
  providerName,
}: {
  provider: string | undefined;
  providerName: string;
}) {
  const readings = useProviderUsage();
  const reading = provider ? readings[provider] : undefined;
  const top = tightestWindow(reading);
  if (!reading || !top) return null;
  const percent = Math.round(top.usedPercent);
  const summary = `${percent}% of ${top.label.toLowerCase()} used`;
  const title = `${providerName} usage${reading.plan ? ` · ${formatPlan(reading.plan)}` : ""}`;
  const details = [
    summary,
    ...reading.windows.map(
      (window) =>
        `${window.label}: ${Math.round(window.usedPercent)}% used${window.resetsAt ? `, resets ${formatWhen(window.resetsAt)}` : ""}`,
    ),
  ].join(". ");
  return (
    // A button so keyboard users can focus it to reveal the details card.
    <button
      type="button"
      aria-label={`${title}: ${details}`}
      className="group/usage relative flex size-7 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 left-0 z-20 w-64 rounded-lg border border-border bg-popover pt-3 pr-3 text-left text-xs text-popover-foreground opacity-0 shadow-md transition-[clip-path,opacity] duration-150 ease-out [clip-path:inset(calc(100%_-_1.75rem)_calc(100%_-_1.75rem)_0_0_round_0.5rem)] group-hover/usage:opacity-100 group-hover/usage:[clip-path:inset(0_round_0.5rem)] group-focus-visible/usage:opacity-100 group-focus-visible/usage:[clip-path:inset(0_round_0.5rem)] motion-reduce:transition-none"
      >
        <span className="block pb-2 pl-3 font-medium">{title}</span>
        <span className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 pl-3 text-muted-foreground">
          {reading.windows.map((window) => (
            <span key={window.label} className="contents">
              <span className="min-w-0 truncate">{window.label}</span>
              <span className="text-right text-foreground tabular-nums">
                {Math.round(window.usedPercent)}%
                {window.resetsAt && (
                  <span className="text-muted-foreground">
                    {" "}
                    · {formatWhen(window.resetsAt)}
                  </span>
                )}
              </span>
            </span>
          ))}
          {reading.balance && (
            <span className="col-span-2">{reading.balance}</span>
          )}
        </span>
        <span className="flex h-7 items-center pl-8 text-muted-foreground tabular-nums">
          {summary}
        </span>
      </span>
      <svg
        aria-hidden="true"
        viewBox="0 0 18 18"
        className="relative z-30 size-4 -rotate-90"
      >
        <circle
          cx="9"
          cy="9"
          r={radius}
          fill="none"
          strokeWidth="2.5"
          className="stroke-foreground/15"
        />
        <circle
          cx="9"
          cy="9"
          r={radius}
          fill="none"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - percent / 100)}
          className="stroke-primary transition-[stroke-dashoffset] motion-reduce:transition-none"
          visibility={percent ? "visible" : "hidden"}
        />
      </svg>
    </button>
  );
}
