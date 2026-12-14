import { HoverCard } from "@/components/ui/hover-card";
import type { Freshness } from "./use-api-map";

function scanTime(timestamp: number | null) {
  return timestamp === null ? "never" : new Date(timestamp).toLocaleString();
}

const shortTime = (timestamp: number | null) =>
  timestamp === null
    ? "never"
    : new Date(timestamp).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      });

export function LiveStatus({
  scanning,
  partial,
  codeComplete,
  apiComplete,
  freshness,
}: {
  scanning: boolean;
  partial: boolean;
  codeComplete: number | null;
  apiComplete: number | null;
  freshness: Freshness;
}) {
  const details = [
    `Code Graph: ${scanTime(codeComplete)}`,
    `API Map: ${scanTime(apiComplete)}`,
    freshness.mode === "polling"
      ? freshness.reason
      : "Scanning APIs as files change.",
  ].join(" · ");
  return (
    <HoverCard content={details} align="end">
      <p
        role="status"
        className="flex items-center gap-1.5 text-xs text-muted-foreground"
      >
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full ${scanning ? "bg-warning motion-safe:animate-pulse" : partial ? "bg-warning" : "bg-success"}`}
        />
        {scanning && "Scanning… · "}
        {codeComplete !== null || apiComplete !== null
          ? `Last complete: code ${shortTime(codeComplete)} · APIs ${shortTime(apiComplete)}`
          : "No complete workspace scan yet"}
        <span className="sr-only">. {details}</span>
      </p>
    </HoverCard>
  );
}
