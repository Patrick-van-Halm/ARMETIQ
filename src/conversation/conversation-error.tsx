import { cn } from "cn";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { InlineError } from "../components/ui/inline-error";
import { Label } from "../components/ui/label";
import { claudeLimitResetAt } from "../engine/claude-limit-reset";
import {
  canCompose,
  claudeLimit,
  type SessionView,
} from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { useAutoContinue } from "./use-auto-continue";

const resetTime = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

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
  // Anchors undated reset times when the session has no message time yet.
  const [openedAt] = useState(Date.now);
  const disconnected = Boolean(session && !session.connected);
  const message =
    startError?.message ??
    (session
      ? (error ?? (disconnected ? "The Pi engine disconnected." : null))
      : null);
  const limit =
    session && !disconnected && !startError && !pi.state.run
      ? claudeLimit(pi.state)
      : null;
  const resetAt = limit
    ? claudeLimitResetAt(limit, pi.state.lastMessageAt ?? openedAt)
    : null;
  const [autoContinue, setAutoContinue] = useAutoContinue(
    resetAt,
    pi.continueAfterLimit,
  );
  if (limit)
    return (
      <div className="px-4 pb-2 sm:px-6">
        <div
          className={cn(
            "mx-auto flex max-w-3xl items-center justify-between gap-3 rounded-lg border border-border bg-card p-4",
            message && "border-destructive/35 bg-destructive/5",
          )}
        >
          <div className="min-w-0 space-y-2">
            <p
              role={message ? "alert" : "status"}
              className="text-sm wrap-anywhere"
            >
              {limit}
            </p>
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
            disabled={!canCompose(pi.state) || Boolean(pi.state.steeringId)}
            onClick={pi.continueAfterLimit}
          >
            Continue
          </Button>
        </div>
      </div>
    );
  if (!message) return null;
  return (
    <div className="px-4 pb-2 sm:px-6">
      <InlineError
        className="mx-auto max-w-3xl"
        message={message}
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
              : undefined
        }
      />
    </div>
  );
}
