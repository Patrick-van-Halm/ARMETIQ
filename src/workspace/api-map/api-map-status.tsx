import { HoverCard } from "@/components/ui/hover-card";
import type { Freshness } from "./use-api-map";

export function LiveStatus({
  scanning,
  updatedAt,
  freshness,
}: {
  scanning: boolean;
  updatedAt: Date | null;
  freshness: Freshness;
}) {
  const time = updatedAt?.toLocaleTimeString();
  let label = "Scanning…";
  if (time)
    label =
      freshness.mode === "watching"
        ? `Watching files · updated ${time}`
        : `Live · checked ${time}`;
  const reason = freshness.mode === "polling" ? freshness.reason : undefined;
  return (
    <HoverCard content={reason} align="end">
      <p
        role="status"
        className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
      >
        <span
          aria-hidden="true"
          className={`size-1.5 rounded-full ${scanning ? "bg-warning motion-safe:animate-pulse" : "bg-success"}`}
        />
        {label}
        {reason && <span className="sr-only">. {reason}</span>}
      </p>
    </HoverCard>
  );
}
