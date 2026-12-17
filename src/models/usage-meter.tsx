import {
  formatPlan,
  formatWhen,
  type ProviderUsage,
  refreshProviderUsage,
  type UsageWindow,
  useProviderUsage,
} from "./provider-usage";
import { type UsageTarget, usageRows } from "./usage-windows";

const lastHoverRefresh = new Map<string, number>();

const leftOf = (window: UsageWindow) => 100 - Math.round(window.usedPercent);

/** One ring of the meter; the coloured arc is what is left of the window. */
function Ring({
  radius,
  left,
  tone,
}: {
  radius: number;
  left: number;
  tone: string;
}) {
  const circumference = 2 * Math.PI * radius;
  return (
    <>
      <circle
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        strokeWidth="2.25"
        className="stroke-foreground/15"
      />
      <circle
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - left / 100)}
        className={`${tone} transition-[stroke-dashoffset] motion-reduce:transition-none`}
        visibility={left ? "visible" : "hidden"}
      />
    </>
  );
}

/**
 * Plan usage as rings: the outer ring is the 5-hour limit, the inner ring the weekly
 * limit for the model. With an agent, the rings show the lowest limit across its
 * providers and a badge counts them. The details card grows out of it on hover or focus.
 */
export function UsageMeter({
  processId,
  provider,
  modelId,
  targets,
  nameOf,
}: {
  processId: string | undefined;
  provider: string | undefined;
  modelId: string | undefined;
  /** The active agent's providers; without it the meter shows the model's provider. */
  targets?: UsageTarget[] | undefined;
  nameOf: (provider: string) => string;
}) {
  const { readings, statuses } = useProviderUsage(processId);
  const shown =
    targets ??
    (provider ? [{ provider, modelIds: modelId ? [modelId] : [] }] : []);
  const { rows, sessions, weeklies, session, weekly } = usageRows(
    readings,
    shown,
  );
  const agent = targets !== undefined;
  // A single model shows nothing until its provider reports usage; an agent lists every provider.
  if (agent ? !rows.length : !rows[0]?.reading || !(session || weekly))
    return null;
  const checking = rows.some(({ provider }) => statuses[provider]?.refreshing);
  function refreshOnHover() {
    if (!processId) return;
    const now = Date.now();
    const providers = rows.flatMap(({ provider }) => {
      const status = statuses[provider];
      if (!status?.hoverRefreshMs || status.refreshing) return [];
      if (now - (lastHoverRefresh.get(provider) ?? 0) < status.hoverRefreshMs)
        return [];
      lastHoverRefresh.set(provider, now);
      return [provider];
    });
    if (providers.length)
      refreshProviderUsage(processId, providers).catch(() => undefined);
  }
  const limits = [session, weekly]
    .map(
      (window) =>
        window && `${leftOf(window)}% of ${window.label.toLowerCase()} left`,
    )
    .filter(Boolean)
    .join(" · ");
  const summary = !agent
    ? limits
    : limits
      ? `Lowest: ${limits}`
      : "No usage reported yet";
  const plan = (reading: ProviderUsage | undefined) =>
    reading?.plan ? ` · ${formatPlan(reading.plan)}` : "";
  const single = rows[0];
  const title = agent
    ? `Agent usage · ${rows.length} ${rows.length === 1 ? "provider" : "providers"}`
    : `${nameOf(single?.provider ?? "")} usage${plan(single?.reading)}`;
  const windowText = (window: UsageWindow) =>
    `${window.label}: ${leftOf(window)}% left${window.resetsAt ? `, resets ${formatWhen(window.resetsAt)}` : ""}`;
  const details = [
    summary,
    ...rows.flatMap(({ provider, reading }) => {
      if (!reading) return [`${nameOf(provider)}: usage unavailable`];
      const lines = [
        ...reading.windows.map(windowText),
        ...(reading.balance ? [reading.balance] : []),
      ];
      return agent
        ? [`${nameOf(provider)}${plan(reading)}: ${lines.join(", ")}`]
        : lines;
    }),
  ].join(". ");
  const relevant = (window: UsageWindow) =>
    sessions.has(window) || weeklies.has(window);
  const dot = (window: UsageWindow) =>
    sessions.has(window)
      ? "bg-secondary-accent"
      : weeklies.has(window)
        ? "bg-primary"
        : "bg-transparent";
  const windowsOf = (reading: ProviderUsage) => (
    <span className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 text-muted-foreground">
      {reading.windows.map((window) => (
        <span key={window.label} className="contents">
          <span className={`size-1.5 rounded-full ${dot(window)}`} />
          <span
            className={`min-w-0 truncate ${relevant(window) ? "text-foreground" : ""}`}
          >
            {window.label}
          </span>
          <span className="text-right text-foreground tabular-nums">
            {leftOf(window)}% left
            {window.resetsAt && (
              <span className="text-muted-foreground">
                {" "}
                · {formatWhen(window.resetsAt)}
              </span>
            )}
          </span>
        </span>
      ))}
      {reading.balance && <span className="col-span-3">{reading.balance}</span>}
    </span>
  );
  return (
    // A button so keyboard users can focus it to reveal the details card.
    <button
      type="button"
      aria-label={`${title}: ${details}`}
      aria-busy={checking}
      onPointerEnter={refreshOnHover}
      onFocus={refreshOnHover}
      className="group/usage relative flex size-7 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 left-0 z-20 w-72 rounded-lg border border-border bg-popover pt-3 pr-3 text-left text-xs text-popover-foreground opacity-0 shadow-md transition-[clip-path,opacity] duration-150 ease-out [clip-path:inset(calc(100%_-_1.75rem)_calc(100%_-_1.75rem)_0_0_round_0.5rem)] group-hover/usage:opacity-100 group-hover/usage:[clip-path:inset(0_round_0.5rem)] group-focus-visible/usage:opacity-100 group-focus-visible/usage:[clip-path:inset(0_round_0.5rem)] motion-reduce:transition-none"
      >
        <span className="block pb-2 pl-3 font-medium">{title}</span>
        {agent ? (
          <span className="block space-y-2 pl-3">
            {rows.map(({ provider, reading }) => (
              <span key={provider} className="block">
                <span className="block truncate pb-1 text-foreground">
                  {nameOf(provider)}
                  <span className="text-muted-foreground">{plan(reading)}</span>
                </span>
                {reading ? (
                  windowsOf(reading)
                ) : (
                  <span className="block text-muted-foreground">
                    Usage unavailable
                  </span>
                )}
              </span>
            ))}
          </span>
        ) : (
          single?.reading && (
            <span className="block pl-3">{windowsOf(single.reading)}</span>
          )
        )}
        <span className="flex min-h-7 items-center py-1 pl-8 text-muted-foreground tabular-nums">
          {checking ? "Checking latest usage…" : summary}
        </span>
      </span>
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        className="relative z-30 size-5 -rotate-90"
      >
        {session && (
          <Ring
            radius={8.75}
            left={leftOf(session)}
            tone="stroke-secondary-accent"
          />
        )}
        {weekly && (
          <Ring
            radius={session ? 4.75 : 8.75}
            left={leftOf(weekly)}
            tone="stroke-primary"
          />
        )}
        {!(session || weekly) && <Ring radius={8.75} left={0} tone="" />}
      </svg>
      {rows.length > 1 && (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 z-30 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-muted px-0.5 text-[0.6rem] leading-none font-medium text-foreground tabular-nums transition-opacity group-hover/usage:opacity-0 group-focus-visible/usage:opacity-0 motion-reduce:transition-none"
        >
          {rows.length}
        </span>
      )}
    </button>
  );
}
