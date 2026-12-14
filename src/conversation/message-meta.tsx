import { HoverCard } from "../components/ui/hover-card";
import {
  formatDuration,
  formatSentAt,
  formatTokens,
  useRunClock,
} from "./reply-stats";

/** Time sent, estimated tokens and, for replies, agent time. Hidden until the
 * message (`group/message`) is hovered or focused; always shown while running. */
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
      className={`flex flex-wrap items-center gap-x-1.5 text-[0.7rem] text-muted-foreground tabular-nums [&>*+*]:before:mr-1.5 [&>*+*]:before:content-['·'] ${runningSince === undefined ? "opacity-0 transition-opacity focus-within:opacity-100 group-focus-within/message:opacity-100 group-hover/message:opacity-100 motion-reduce:transition-none" : ""} ${className}`}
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
