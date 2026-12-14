import { useState } from "react";
import {
  formatPlan,
  formatWhen,
  refreshProviderUsage,
  type UsageWindow,
  useProviderUsage,
} from "./provider-usage";
import { meterWindows } from "./usage-windows";

// Claude reads usage by starting its agent, so hovering asks at most this often.
const hoverRefreshMs = 30_000;
let lastHoverRefresh = 0;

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
 * Plan usage of the active provider as rings: the outer ring is the 5-hour limit, the
 * inner ring the weekly limit for the active model. The details card grows out of it on
 * hover or focus.
 */
export function UsageMeter({
  provider,
  providerName,
  modelId,
}: {
  provider: string | undefined;
  providerName: string;
  modelId: string | undefined;
}) {
  const readings = useProviderUsage();
  const reading = provider ? readings[provider] : undefined;
  const { session, weekly } = meterWindows(reading, modelId);
  const [checkingSince, setCheckingSince] = useState<number>();
  if (!reading || !(session || weekly)) return null;
  const checking =
    checkingSince !== undefined && reading.updatedAt < checkingSince;
  function refreshOnHover() {
    if (provider !== "claude-code") return;
    const now = Date.now();
    if (now - lastHoverRefresh < hoverRefreshMs) return;
    lastHoverRefresh = now;
    setCheckingSince(now);
    // The engine gives up after 90 seconds and keeps the last reading.
    window.setTimeout(() => setCheckingSince(undefined), 90_000);
    refreshProviderUsage().catch(() => setCheckingSince(undefined));
  }
  const summary = [
    session && `${leftOf(session)}% of 5-hour limit left`,
    weekly &&
      `${leftOf(weekly)}% ${session ? "weekly" : `of ${weekly.label.toLowerCase()} left`}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const title = `${providerName} usage${reading.plan ? ` · ${formatPlan(reading.plan)}` : ""}`;
  const details = [
    summary,
    ...reading.windows.map(
      (window) =>
        `${window.label}: ${leftOf(window)}% left${window.resetsAt ? `, resets ${formatWhen(window.resetsAt)}` : ""}`,
    ),
  ].join(". ");
  const dot = (window: UsageWindow) =>
    window === session
      ? "bg-secondary-accent"
      : window === weekly
        ? "bg-primary"
        : "bg-transparent";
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
        <span className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 pl-3 text-muted-foreground">
          {reading.windows.map((window) => (
            <span key={window.label} className="contents">
              <span className={`size-1.5 rounded-full ${dot(window)}`} />
              <span
                className={`min-w-0 truncate ${window === session || window === weekly ? "text-foreground" : ""}`}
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
          {reading.balance && (
            <span className="col-span-3">{reading.balance}</span>
          )}
        </span>
        <span className="flex h-7 items-center pl-8 text-muted-foreground tabular-nums">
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
      </svg>
    </button>
  );
}
