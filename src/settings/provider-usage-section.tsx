import { LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { useToast } from "../components/ui/toast";
import {
  formatPlan,
  formatWhen,
  redeemUsageReset,
  refreshProviderUsage,
  type UsageReset,
  useProviderUsage,
} from "../models/provider-usage";

const dateTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function ResetRow({
  provider,
  reset,
  disabled,
}: {
  provider: string;
  reset: UsageReset;
  disabled: boolean;
}) {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (confirming) {
      opened.current = true;
      confirmRef.current?.focus();
    } else if (opened.current) {
      opened.current = false;
      triggerRef.current?.focus();
    }
  }, [confirming]);
  // The Settings dialog closes on Esc from a document capture listener; a window capture
  // listener runs first, so Esc here cancels only the confirmation.
  useEffect(() => {
    if (!confirming) return;
    const cancel = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        !areaRef.current?.contains(document.activeElement)
      )
        return;
      event.preventDefault();
      setConfirming(false);
    };
    window.addEventListener("keydown", cancel, { capture: true });
    return () =>
      window.removeEventListener("keydown", cancel, { capture: true });
  }, [confirming]);

  async function redeem() {
    setBusy(true);
    setError(null);
    try {
      const result = await redeemUsageReset(provider, reset.id);
      if (result.ok)
        toast.show({
          id: "usage-reset",
          tone: "success",
          message: result.message,
        });
      else setError(result.message);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  const expiry = reset.expiresAt
    ? `Expires ${dateTime.format(reset.expiresAt)}`
    : null;
  return (
    <li className="py-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm">{reset.title}</p>
          <p className="text-xs text-muted-foreground">
            {[reset.description, expiry].filter(Boolean).join(" · ") ||
              "Resets your current usage limits"}
          </p>
        </div>
        {confirming ? (
          <div ref={areaRef} className="flex items-center gap-1">
            <span className="text-xs text-muted-foreground">
              Use it now? This can’t be undone.
            </span>
            <Button
              ref={confirmRef}
              size="sm"
              disabled={busy}
              onClick={() => void redeem()}
            >
              {busy && (
                <LoaderCircle
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              )}
              Use reset
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            ref={triggerRef}
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => setConfirming(true)}
          >
            Use reset
          </Button>
        )}
      </div>
      {error && <InlineError compact className="mt-2" message={error} />}
    </li>
  );
}

/** A provider's plan usage, with its limit windows and any banked resets. */
export function ProviderUsageSection({
  provider,
  canRefresh,
}: {
  provider: string;
  canRefresh: boolean;
}) {
  const reading = useProviderUsage()[provider];
  // The reading a refresh started from; a newer reading, or 30 seconds, ends it.
  const [refreshedFrom, setRefreshedFrom] = useState<number | null>(null);
  const refreshing =
    refreshedFrom !== null && reading?.updatedAt === refreshedFrom;
  useEffect(() => {
    if (!refreshing) return;
    const timer = setTimeout(() => setRefreshedFrom(null), 30_000);
    return () => clearTimeout(timer);
  }, [refreshing]);
  if (!reading) return null;

  return (
    <section
      aria-label="Plan usage"
      className="mt-4 border-t border-border pt-3"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h4 className="text-xs font-medium">
          Usage
          {reading.plan && (
            <span className="font-normal text-muted-foreground">
              {" "}
              · {formatPlan(reading.plan)} plan
            </span>
          )}
        </h4>
        <Button
          variant="ghost"
          size="xs"
          disabled={!canRefresh || refreshing}
          aria-label="Refresh usage"
          onClick={() => {
            setRefreshedFrom(reading.updatedAt);
            refreshProviderUsage().catch(() => setRefreshedFrom(null));
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={
              refreshing ? "animate-spin motion-reduce:animate-none" : ""
            }
          />
          <span className="text-muted-foreground tabular-nums">
            Updated {dateTime.format(reading.updatedAt)}
          </span>
        </Button>
      </div>
      <ul className="mt-2 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {reading.windows.map((window) => {
          const percent = Math.round(window.usedPercent);
          return (
            <li key={window.label} className="min-w-0">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="min-w-0 truncate">{window.label}</span>
                <span className="text-muted-foreground tabular-nums">
                  {percent}% used
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={window.label}
                aria-valuenow={percent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="mt-1 h-1.5 overflow-hidden rounded-full bg-foreground/15"
              >
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${percent}%` }}
                />
              </div>
              {window.resetsAt && (
                <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                  Resets {formatWhen(window.resetsAt)}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {reading.balance && (
        <p className="mt-2 text-xs text-muted-foreground">{reading.balance}</p>
      )}
      {reading.resets.length > 0 && (
        <div className="mt-3">
          <h4 className="text-xs font-medium">
            Usage resets{" "}
            <span className="font-normal text-muted-foreground">
              · {reading.resets.length} available
            </span>
          </h4>
          <ul className="divide-y divide-border">
            {reading.resets.map((reset) => (
              <ResetRow
                key={reset.id}
                provider={provider}
                reset={reset}
                disabled={!canRefresh}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
