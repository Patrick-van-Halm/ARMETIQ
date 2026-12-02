import { formatDuration, formatSentAt, formatTokens } from "./reply-stats";

/** Time sent, estimated tokens and, for replies, agent time. */
export function MessageMeta({
  sentAt,
  tokens,
  durationMs,
  className = "",
}: {
  sentAt?: number | undefined;
  tokens?: number | undefined;
  durationMs?: number | undefined;
  className?: string;
}) {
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
