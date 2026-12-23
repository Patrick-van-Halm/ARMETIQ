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

export function ResetRow({
  processId,
  provider,
  reset,
  disabled,
  onRedeemed,
}: {
  processId: string | undefined;
  provider: string;
  reset: UsageReset;
  disabled: boolean;
  onRedeemed?: () => void;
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
      const result = await redeemUsageReset(processId, provider, reset.id);
      if (result.ok) {
        onRedeemed?.();
        toast.show({
          id: "usage-reset",
          tone: "success",
          message: result.message,
        });
      } else setError(result.message);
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
          <div ref={areaRef} className="flex flex-wrap items-center gap-1">
            <span className="text-xs text-muted-foreground">
              Use it now? This can’t be undone.
            </span>
            <Button
              ref={confirmRef}
              size="sm"
              disabled={busy || disabled}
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
  processId,
  provider,
  canRefresh,
}: {
  processId: string | undefined;
  provider: string;
  canRefresh: boolean;
}) {
  const { readings, statuses } = useProviderUsage(processId);
  const reading = readings[provider];
  const status = statuses[provider];
  const refreshing = status?.refreshing ?? false;
  if (!reading && !status) return null;

  return (
    <section
      aria-label="Plan usage"
      className="mt-4 border-t border-border pt-3"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h4 className="text-xs font-medium">
          Usage
          {reading?.plan && (
            <span className="font-normal text-muted-foreground">
              {" "}
              · {formatPlan(reading.plan)} plan
            </span>
          )}
        </h4>
        <Button
          variant="ghost"
          size="xs"
          disabled={!processId || !canRefresh || refreshing}
          aria-label="Refresh usage"
          aria-busy={refreshing}
          onClick={() =>
            refreshProviderUsage(processId, [provider]).catch(() => undefined)
          }
        >
          <RefreshCw
            aria-hidden="true"
            className={
              refreshing ? "animate-spin motion-reduce:animate-none" : ""
            }
          />
          <span className="text-muted-foreground tabular-nums">
            {refreshing
              ? "Checking…"
              : reading
                ? `Updated ${dateTime.format(reading.updatedAt)}`
                : "Refresh"}
          </span>
        </Button>
      </div>
      {status?.failed && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          Could not refresh usage. Try again.
        </p>
      )}
      {!reading && !refreshing && !status?.failed && (
        <p className="mt-2 text-xs text-muted-foreground">
          No usage reported yet.
        </p>
      )}
      {reading && (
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
      )}
      {reading?.balance && (
        <p className="mt-2 text-xs text-muted-foreground">{reading.balance}</p>
      )}
      {reading && reading.resets.length > 0 && (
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
                key={`${processId}:${reset.id}`}
                processId={processId}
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
