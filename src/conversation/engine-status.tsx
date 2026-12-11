import { cn } from "cn";
import { RevealLabel } from "../components/ui/reveal-label";
import type { Model } from "../engine/pi-workspace-state";

function engineStatus({ listener, operation, session }: Model) {
  if (listener === "failed")
    return { label: "Pi engine status unavailable", tone: "bg-destructive" };
  if (listener === "connecting")
    return { label: "Checking Pi engine…", tone: "bg-muted-foreground" };
  if (session?.connected && session.ready)
    return { label: "Pi engine ready", tone: "bg-success" };
  if (operation === "start" || session?.connected)
    return {
      label: "Starting Pi engine…",
      tone: "bg-warning animate-pulse motion-reduce:animate-none",
    };
  if (session)
    return { label: "Pi engine disconnected", tone: "bg-destructive" };
  return { label: "No Pi engine session", tone: "bg-muted-foreground" };
}

/** Engine connection light; its label slides out on hover. */
export function EngineStatus({
  state,
  className,
}: {
  state: Model;
  className?: string;
}) {
  const { label, tone } = engineStatus(state);
  return (
    <p
      role="status"
      className={cn(
        "group/reveal flex size-5 items-center justify-center",
        className,
      )}
    >
      <span className="sr-only">{label}</span>
      <RevealLabel className="-right-1 pr-7 font-normal text-muted-foreground">
        {label}
      </RevealLabel>
      <span
        aria-hidden="true"
        className={`relative size-2 rounded-full ${tone}`}
      />
    </p>
  );
}
