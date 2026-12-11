import { useEffect, useState } from "react";
import type { ToolActivity } from "../engine/pi-events";

function formatDuration(ms: number) {
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`;
  return formatElapsed(Math.floor(ms / 1_000));
}

function formatElapsed(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes ? `${minutes}m ${remainder}s` : `${remainder}s`;
}

function Duration({ text }: { text: string }) {
  return (
    <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
      <span className="sr-only">Elapsed time: </span>
      {text}
    </span>
  );
}

export function RunningDuration({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <Duration
      text={formatElapsed(Math.max(0, Math.floor((now - startedAt) / 1_000)))}
    />
  );
}

export function ToolRuntime({ item }: { item: ToolActivity }) {
  if (item.status === "Running" && item.startedAt !== undefined) {
    return <RunningDuration startedAt={item.startedAt} />;
  }
  return item.durationMs === undefined ? null : (
    <Duration text={formatDuration(item.durationMs)} />
  );
}
