import { HoverCard } from "../components/ui/hover-card";
import type { TimelineItem } from "../engine/pi-events";
import {
  agentTime,
  formatDuration,
  formatSentAt,
  formatTokens,
  useRunClock,
} from "./reply-stats";

/** Session total, still counting while the agent thinks or runs tools. */
export function AgentTimeTotal({
  items,
  running,
}: {
  items: TimelineItem[];
  running: boolean;
}) {
  const total = agentTime(items, useRunClock(running));
  return total < 1000 ? null : (
    <HoverCard
      content="Total time the agent spent on replies in this session"
      side="top"
    >
      <span className="px-1 text-muted-foreground text-xs tabular-nums">
        {formatDuration(total)} agent time
      </span>
    </HoverCard>
  );
}

/** Time sent, estimated tokens and, for replies, agent time. */
export function MessageMeta({
  sentAt,
  tokens,
  durationMs: recordedMs,
  runningSince,
  className = "",
}: {
  sentAt?: number | undefined;
  tokens?: number | undefined;
  durationMs?: number | undefined;
  /** While the reply is in progress, agent time keeps counting from here. */
  runningSince?: number | undefined;
  className?: string;
}) {
  const now = useRunClock(runningSince !== undefined);
  const durationMs =
    now !== undefined && runningSince !== undefined
      ? Math.max(recordedMs ?? 0, now - runningSince)
      : recordedMs;
  const hasTokens = tokens !== undefined && tokens > 0;
  const hasDuration = durationMs !== undefined && durationMs >= 1000;
  if (sentAt === undefined && !hasTokens && !hasDuration) return null;
  return (
    <p
      className={`flex flex-wrap items-center gap-x-1.5 text-[0.7rem] text-muted-foreground tabular-nums [&>*+*]:before:mr-1.5 [&>*+*]:before:content-['·'] ${className}`}
    >
      {sentAt !== undefined && (
        <HoverCard content={new Date(sentAt).toLocaleString()}>
          <time dateTime={new Date(sentAt).toISOString()}>
            {formatSentAt(sentAt)}
          </time>
        </HoverCard>
      )}
      {hasTokens && (
        <HoverCard content="Estimated from the visible text">
          <span>{formatTokens(tokens)}</span>
        </HoverCard>
      )}
      {hasDuration && (
        <HoverCard content="Agent time from your message to the reply's last activity">
          <span>{formatDuration(durationMs)}</span>
        </HoverCard>
      )}
    </p>
  );
}
