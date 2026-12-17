import { invoke } from "@tauri-apps/api/core";
import { Archive, Copy, LoaderCircle, Pin } from "lucide-react";
import { type KeyboardEventHandler, useEffect, useId, useRef } from "react";
import { ExtendingText } from "@/components/ui/extending-text";
import { HoverCard } from "@/components/ui/hover-card";
import { pendingDialogActivity } from "../browser/browser-request";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../components/ui/context-menu";
import { useToast } from "../components/ui/toast";
import { errorText, type PiDialog } from "../engine/pi-events";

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
  worktree,
  timestamp,
  today,
  dialog,
  busy,
  unread,
  disabled,
  archived,
  shortcuts,
  onKeyDown,
  onClick,
  transcript,
  position,
  actions,
  pinned,
  onRename,
}: {
  active: boolean;
  label: string;
  worktree?: string;
  timestamp: number | null;
  today: Date;
  dialog?: PiDialog | undefined;
  busy: boolean;
  unread: boolean;
  disabled?: boolean;
  archived?: boolean;
  shortcuts?: string | undefined;
  onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
  onClick: () => void;
  /** Saved session whose transcript path the context menu copies. */
  transcript?: { checkout: string; id: string } | undefined;
  /** Row index; when the active row moves, the list scrolls to keep it visible. */
  position?: number;
  pinned?: boolean;
  onRename?: (() => void) | undefined;
  actions?: { label: string; onSelect: () => void; disabled?: boolean }[];
}) {
  const gradientId = useId();
  const rowRef = useRef<HTMLButtonElement>(null);
  // Runs only when the active row moves, so scrolling the list by hand isn't undone.
  useEffect(() => {
    if (active && position !== undefined)
      rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [active, position]);
  const toast = useToast();
  const date = timestamp ? new Date(timestamp) : null;

  async function copyTranscriptPath(checkout: string, id: string) {
    const toastId = `transcript-path:${id}`;
    try {
      const path = await invoke<string>("session_transcript_path", {
        checkout,
        sessionId: id,
      });
      await navigator.clipboard.writeText(path);
      toast.show({
        id: toastId,
        tone: "success",
        message: "Copied transcript path.",
      });
    } catch (error) {
      toast.show({
        id: toastId,
        tone: "error",
        message: errorText(error, "Could not copy the transcript path."),
      });
    }
  }

  const dialogActivity = pendingDialogActivity(dialog, active);
  const row = (
    <button
      ref={rowRef}
      type="button"
      aria-current={active ? "true" : undefined}
      aria-keyshortcuts={shortcuts}
      onKeyDown={onKeyDown}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onClick}
      onDoubleClick={onRename}
      className={`relative flex ${worktree ? "min-h-11" : "h-8"} w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-sm transition-colors focus-visible:-outline-offset-2 aria-disabled:cursor-default ${
        active
          ? "bg-accent font-medium text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground aria-disabled:opacity-50"
      }`}
    >
      {archived && <Archive aria-hidden="true" className="size-4 shrink-0" />}
      {pinned && <Pin aria-label="Pinned" className="size-3.5 shrink-0" />}
      {worktree ? (
        <span className="flex min-w-0 flex-1 flex-col text-foreground">
          <ExtendingText className="text-xs text-muted-foreground">
            {worktree}
          </ExtendingText>
          <ExtendingText>{label}</ExtendingText>
        </span>
      ) : (
        <ExtendingText className="min-w-0 flex-1">{label}</ExtendingText>
      )}
      {date && Number.isFinite(date.getTime()) && (
        <HoverCard content={date.toLocaleString()} align="end">
          <time
            className="min-w-0 truncate text-[0.7rem] font-normal text-muted-foreground tabular-nums"
            dateTime={date.toISOString()}
          >
            {messageTime(date, today)}
          </time>
        </HoverCard>
      )}
      {dialogActivity?.waiting ? (
        <>
          <HoverCard content={dialogActivity.label} align="end">
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-full bg-warning"
            />
          </HoverCard>
          <span className="sr-only">{dialogActivity.label}</span>
        </>
      ) : busy || dialogActivity ? (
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
          <span className="sr-only">{dialogActivity?.label ?? "Working"}</span>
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
  if (!transcript && !actions?.length) return row;
  // Right-click, Shift+F10, and the Menu key open the session actions.
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {actions?.map(({ label, onSelect, disabled }) => (
          <ContextMenuItem key={label} onSelect={onSelect} disabled={disabled}>
            {label}
          </ContextMenuItem>
        ))}
        {transcript && (
          <ContextMenuItem
            onSelect={() =>
              void copyTranscriptPath(transcript.checkout, transcript.id)
            }
          >
            <Copy aria-hidden="true" /> Copy transcript path
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
