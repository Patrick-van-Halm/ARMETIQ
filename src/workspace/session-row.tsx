import { ArchiveRestore, LoaderCircle } from "lucide-react";
import { type KeyboardEventHandler, useId } from "react";

function messageTime(date: Date, today: Date): string {
  const time = { hour: "numeric", minute: "2-digit" } as const;
  return date.toLocaleString(
    [],
    date.toDateString() === today.toDateString()
      ? time
      : {
          ...time,
          month: "short",
          day: "numeric",
          year:
            date.getFullYear() === today.getFullYear() ? undefined : "numeric",
        },
  );
}

export function SessionRow({
  active,
  label,
  timestamp,
  today,
  waiting = false,
  busy,
  unread,
  disabled,
  archived,
  shortcuts,
  onKeyDown,
  onClick,
}: {
  active: boolean;
  label: string;
  timestamp: number | null;
  today: Date;
  waiting?: boolean;
  busy: boolean;
  unread: boolean;
  disabled?: boolean;
  archived?: boolean;
  shortcuts?: string | undefined;
  onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
  onClick: () => void;
}) {
  const gradientId = useId();
  const date = timestamp ? new Date(timestamp) : null;
  return (
    <button
      type="button"
      aria-current={active ? "true" : undefined}
      title={archived ? `Restore ${label}` : label}
      aria-label={archived ? `Restore ${label}` : undefined}
      aria-keyshortcuts={shortcuts}
      onKeyDown={onKeyDown}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onClick}
      className={`relative flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 text-left text-sm transition-colors focus-visible:-outline-offset-2 aria-disabled:cursor-default ${
        active
          ? "bg-accent font-medium text-foreground before:absolute before:inset-y-1.5 before:-left-[0.4375rem] before:w-0.5 before:rounded-full before:bg-primary"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground aria-disabled:opacity-50"
      }`}
    >
      {archived && (
        <ArchiveRestore aria-hidden="true" className="size-4 shrink-0" />
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {date && Number.isFinite(date.getTime()) && (
        <time
          className="min-w-0 truncate text-[0.7rem] font-normal text-muted-foreground tabular-nums"
          dateTime={date.toISOString()}
          title={date.toLocaleString()}
        >
          {messageTime(date, today)}
        </time>
      )}
      {waiting ? (
        <>
          <span
            aria-hidden="true"
            title="Waiting for your answer"
            className="size-2.5 shrink-0 rounded-full bg-warning"
          />
          <span className="sr-only">Waiting for your answer</span>
        </>
      ) : busy ? (
        <>
          <LoaderCircle
            aria-hidden="true"
            stroke={`url(#${gradientId})`}
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          >
            <defs>
              <linearGradient id={gradientId} x2="1" y2="1">
                <stop stopColor="var(--primary)" />
                <stop offset="1" stopColor="var(--color-sky-500)" />
              </linearGradient>
            </defs>
          </LoaderCircle>
          <span className="sr-only">Working</span>
        </>
      ) : unread ? (
        <>
          <span
            aria-hidden="true"
            className="size-2.5 shrink-0 rounded-full bg-linear-to-br from-primary to-sky-500"
          />
          <span className="sr-only">Unread response</span>
        </>
      ) : null}
    </button>
  );
}
