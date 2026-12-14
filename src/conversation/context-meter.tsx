const compact = new Intl.NumberFormat(undefined, { notation: "compact" });
const radius = 7;
const circumference = 2 * Math.PI * radius;

/** Context use as a ring; the details card grows out of it on hover or focus. */
export function ContextMeter({
  contextTokens,
  contextWindow,
  sessionTokens,
  agentTime,
}: {
  contextTokens: number | null;
  contextWindow: number | null;
  sessionTokens: number | null;
  /** Formatted agent working time this session, when known. */
  agentTime?: string | undefined;
}) {
  const percent =
    contextTokens !== null && contextWindow
      ? Math.min(100, Math.round((contextTokens / contextWindow) * 100))
      : null;
  const rows = [
    contextTokens !== null && ["Context used", contextTokens],
    contextWindow !== null && ["Context limit", contextWindow],
    sessionTokens !== null && ["Session total", sessionTokens],
  ].filter((row): row is [string, number] => Boolean(row));
  const summary =
    percent !== null
      ? `${percent}% of context used`
      : contextTokens !== null
        ? `${compact.format(contextTokens)} context tokens`
        : "Context use not known yet";
  const details = [
    summary,
    ...rows.map(([label, n]) => `${label}: ${n.toLocaleString()} tokens`),
    ...(agentTime ? [`Agent time this session: ${agentTime}`] : []),
  ].join(". ");
  return (
    // A button so keyboard users can focus it to reveal the details card.
    <button
      type="button"
      aria-label={`Context window: ${details}`}
      className="group/context relative flex size-7 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute text-left right-0 bottom-0 z-20 w-60 rounded-lg border border-border bg-popover pt-3 pl-3 text-xs text-popover-foreground opacity-0 shadow-md transition-[clip-path,opacity] duration-150 ease-out [clip-path:inset(calc(100%_-_1.75rem)_0_0_calc(100%_-_1.75rem)_round_0.5rem)] group-hover/context:opacity-100 group-hover/context:[clip-path:inset(0_round_0.5rem)] group-focus-visible/context:opacity-100 group-focus-visible/context:[clip-path:inset(0_round_0.5rem)] motion-reduce:transition-none"
      >
        <span className="block pr-3 pb-2 font-medium">Context window</span>
        <span className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 pr-3 text-muted-foreground">
          {rows.map(([label, n]) => (
            <span key={label} className="contents">
              <span>{label}</span>
              <span className="text-right text-foreground tabular-nums">
                {n.toLocaleString()}
              </span>
            </span>
          ))}
          {agentTime && (
            <span className="contents">
              <span>Agent time</span>
              <span className="text-right text-foreground tabular-nums">
                {agentTime}
              </span>
            </span>
          )}
        </span>
        <span className="flex h-7 items-center pr-8 text-muted-foreground tabular-nums">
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
          strokeDashoffset={circumference * (1 - (percent ?? 0) / 100)}
          className="stroke-primary transition-[stroke-dashoffset] motion-reduce:transition-none"
          visibility={percent ? "visible" : "hidden"}
        />
      </svg>
    </button>
  );
}
