import { cn } from "cn";
import { useEffect, useState } from "react";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { InlineError } from "../components/ui/inline-error";
import { Label } from "../components/ui/label";
import {
  networkErrorMessage,
  recoverableChatQuota,
  retryableNetworkReply,
} from "../engine/chat-quota";
import { canCompose, type SessionView } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import {
  refreshProviderUsage,
  useProviderUsage,
} from "../models/provider-usage";
import { ResetRow } from "../settings/provider-usage-section";
import { useAutoContinue } from "./use-auto-continue";

const resetTime = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

function ChatReset({
  processId,
  provider,
  disabled,
  onRedeemed,
}: {
  processId: string;
  provider: string;
  disabled: boolean;
  onRedeemed: () => void;
}) {
  const { readings, statuses } = useProviderUsage(processId);
  const status = statuses[provider];
  useEffect(() => {
    if (status?.supportsResets)
      void refreshProviderUsage(processId, [provider]).catch(() => undefined);
  }, [processId, provider, status?.supportsResets]);

  const reset = readings[provider]?.resets[0];
  if (!reset || !status || status.failed) return null;
  return (
    <ul className="border-t border-border">
      <ResetRow
        key={reset.id}
        processId={processId}
        provider={provider}
        reset={reset}
        disabled={disabled || status.refreshing}
        onRedeemed={onRedeemed}
      />
    </ul>
  );
}

export function ConversationError({
  pi,
  session,
  canSwitch,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  session: SessionView["session"];
  canSwitch: boolean;
}) {
  const { startError, error } = pi.state;
  const disconnected = Boolean(session && !session.connected);
  const message =
    startError?.message ??
    (session
      ? (error ?? (disconnected ? "The Pi engine disconnected." : null))
      : null);
  const quota =
    session && !disconnected && !startError
      ? recoverableChatQuota(pi.state)
      : null;
  const [redeemedKey, setRedeemedKey] = useState<string | null>(null);
  const quotaKey =
    quota && `${session?.processId}:${quota.provider}:${quota.timestamp}`;
  const redeemed = quotaKey !== null && quotaKey === redeemedKey;
  const resetAt = !redeemed && quota?.auto ? quota.resetsAt : null;
  const [autoContinue, setAutoContinue] = useAutoContinue(
    redeemed ? null : quota,
    pi.continueReply,
  );
  if (quota && session) {
    const disabled = !canCompose(pi.state) || Boolean(pi.state.steeringId);
    return (
      <div className="px-4 pb-2 sm:px-6">
        <div
          className={cn(
            "mx-auto max-w-3xl space-y-3 rounded-lg border border-border bg-card p-4",
            !redeemed && message && "border-destructive/35 bg-destructive/5",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-2">
              <p
                role={!redeemed && message ? "alert" : "status"}
                className="text-sm wrap-anywhere"
              >
                {redeemed
                  ? "Usage reset. Select Continue to resume."
                  : quota.message}
              </p>
              {!redeemed && resetAt === null && quota.resetsAt !== null && (
                <p className="text-xs text-muted-foreground">
                  Usage resets {resetTime.format(quota.resetsAt)}.
                </p>
              )}
              {resetAt !== null && (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="auto-continue-after-limit"
                    checked={autoContinue}
                    onCheckedChange={(checked) =>
                      setAutoContinue(checked === true)
                    }
                  />
                  <Label
                    htmlFor="auto-continue-after-limit"
                    className="text-xs font-normal text-muted-foreground"
                  >
                    Continue automatically after reset (
                    {resetTime.format(resetAt)})
                  </Label>
                </div>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              disabled={disabled}
              onClick={() => void pi.continueReply(quota)}
            >
              Continue
            </Button>
          </div>
          {!redeemed && (
            <ChatReset
              key={quotaKey}
              onRedeemed={() => setRedeemedKey(quotaKey)}
              processId={session.processId}
              provider={quota.provider}
              disabled={disabled}
            />
          )}
        </div>
      </div>
    );
  }
  if (!message) return null;
  const retry =
    session && !disconnected && !startError
      ? retryableNetworkReply(pi.state)
      : null;
  return (
    <div className="px-4 pb-2 sm:px-6">
      <InlineError
        className="mx-auto max-w-3xl"
        message={networkErrorMessage(message) ?? message}
        detail={
          disconnected
            ? "Reopen the session to continue. Check the transcript before resending a prompt."
            : undefined
        }
        action={
          startError
            ? {
                label: "Retry session",
                disabled: !canSwitch,
                onClick: () => {
                  if (startError.setup) void pi.startProviderSetup();
                  else
                    void pi.startSession(
                      startError.args.sessionId,
                      startError.args.checkout,
                      {
                        temporary: startError.args.temporary,
                        oneOff: startError.args.oneOff,
                      },
                    );
                },
              }
            : disconnected && session
              ? {
                  label: pi.state.workspace
                    ? "Reopen session"
                    : "Start new session",
                  disabled: !canSwitch,
                  onClick: () => {
                    if (pi.state.workspace) void pi.startSession(session.id);
                    else void pi.newSession();
                  },
                }
              : retry
                ? {
                    label: "Retry",
                    disabled:
                      !canCompose(pi.state) || Boolean(pi.state.steeringId),
                    onClick: () => void pi.continueReply(retry),
                  }
                : undefined
        }
      />
    </div>
  );
}
