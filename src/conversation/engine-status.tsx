import { cn } from "cn";
import { HoverCard } from "../components/ui/hover-card";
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

/** Engine connection light; its label shows on hover. */
export function EngineStatus({
  state,
  className,
}: {
  state: Model;
  className?: string;
}) {
  const { label, tone } = engineStatus(state);
  return (
    <HoverCard content={label} side="top" align="end">
      <p
        role="status"
        className={cn("flex size-5 items-center justify-center", className)}
      >
        <span className="sr-only">{label}</span>
        <span aria-hidden="true" className={`size-2 rounded-full ${tone}`} />
      </p>
    </HoverCard>
  );
}
