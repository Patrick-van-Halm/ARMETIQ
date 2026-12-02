import { CircleAlert, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { type UpdateComponent, useUpdateStatus } from "./use-update-status";

function progressText({ agent, version, target }: UpdateComponent) {
  if (!version) return `Installing ${agent ?? "an agent"}…`;
  return target
    ? `Updating ${agent ?? "an agent"} to ${target}…`
    : `Updating ${agent ?? "an agent"}…`;
}

// Shows when an ACP agent, or the Node.js runtime it runs on, installs or updates, and
// keeps a failed install visible until it's dismissed.
export function AgentInstallOverlay() {
  const { status } = useUpdateStatus();
  const busy = status?.components.find(
    (component) => component.agent && component.phase === "updating",
  );
  const [failure, setFailure] = useState<UpdateComponent | null>(null);
  const installing = useRef(new Set<string>());

  useEffect(() => {
    for (const component of status?.components ?? []) {
      if (!component.agent) continue;
      if (component.phase === "updating") {
        installing.current.add(component.id);
        // aislop-ignore-next-line react/set-state-in-effect -- tracks install transitions from engine status events
        setFailure(null);
      } else if (installing.current.delete(component.id)) {
        // Only an install the user saw start is reported here; About lists every failure.
        if (component.phase === "failed") setFailure(component);
      }
    }
  }, [status]);

  if (!busy && !failure) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-50 flex justify-center px-4">
      {busy ? (
        <div
          role="status"
          className="pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-lg border border-border bg-card p-4 shadow-lg"
        >
          <LoaderCircle
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 animate-spin text-primary"
          />
          <div className="min-w-0">
            <p className="text-sm font-medium">{progressText(busy)}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {busy.id === "node"
                ? "ARMETIQ needs this to run agents. It only downloads once."
                : "This can take a minute. It continues on its own when it's done."}
            </p>
          </div>
        </div>
      ) : (
        failure && (
          <div
            role="alert"
            // The tint sits on a solid card so the page behind stays hidden.
            className="pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-lg border border-destructive/35 bg-card bg-linear-to-b from-destructive/5 to-destructive/5 p-4 shadow-lg"
          >
            <CircleAlert
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-destructive"
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">
                Couldn't install {failure.agent ?? "the agent"}
              </p>
              {failure.message && (
                <p className="mt-1 break-words text-xs text-muted-foreground">
                  {failure.message}
                </p>
              )}
              <p className="mt-1 text-xs text-muted-foreground">
                Try again by sending your message or signing in again.
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Dismiss"
              onClick={() => setFailure(null)}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        )
      )}
    </div>
  );
}
