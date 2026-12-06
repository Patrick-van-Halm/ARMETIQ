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
    <span
      className="px-1 text-muted-foreground text-xs tabular-nums"
      title="Total time the agent spent on replies in this session"
    >
      {formatDuration(total)} agent time
    </span>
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
        <time
          dateTime={new Date(sentAt).toISOString()}
          title={new Date(sentAt).toLocaleString()}
        >
          {formatSentAt(sentAt)}
        </time>
      )}
      {hasTokens && (
        <span title="Estimated from the visible text">
          {formatTokens(tokens)}
        </span>
      )}
      {hasDuration && (
        <span title="Agent time from your message to the reply's last activity">
          {formatDuration(durationMs)}
        </span>
      )}
    </p>
  );
}
