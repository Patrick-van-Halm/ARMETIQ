import { cn } from "cn";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { InlineError } from "../components/ui/inline-error";
import { Label } from "../components/ui/label";
import { recoverableChatQuota } from "../engine/chat-quota";
import { canCompose, type SessionView } from "../engine/pi-workspace-state";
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
  const resetAt = quota?.auto ? quota.resetsAt : null;
  const [autoContinue, setAutoContinue] = useAutoContinue(
    quota,
    pi.continueAfterLimit,
  );
  if (quota)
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
              {quota.message}
            </p>
            {resetAt === null && quota.resetsAt !== null && (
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
            disabled={!canCompose(pi.state) || Boolean(pi.state.steeringId)}
            onClick={() => void pi.continueAfterLimit(quota)}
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
