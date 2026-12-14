import { useState } from "react";
import { Button } from "../components/ui/button";
import { ExtendingText } from "../components/ui/extending-text";
import { HoverCard } from "../components/ui/hover-card";
import { displayPath } from "../display-path";
import type { TodoSession } from "./todo-sessions";
import type { Todo } from "./todo-store";

function sessionValue({ root, id }: TodoSession) {
  return JSON.stringify([root, id]);
}

function focusPicker(select: HTMLSelectElement | null) {
  if (select) requestAnimationFrame(() => select.focus());
}

export function TodoRowSessions({
  todo,
  sessions,
  picking,
  canOpen,
  suggestDone,
  onCancel,
  onLink,
  onOpen,
  onDone,
}: {
  todo: Todo;
  sessions: TodoSession[];
  picking: boolean;
  canOpen: boolean;
  suggestDone: boolean;
  onCancel: () => void;
  onLink: (session: TodoSession) => void;
  onOpen: (session: TodoSession) => void;
  onDone: () => void;
}) {
  const [picked, setPicked] = useState("");
  const { session, source } = todo;
  const chosen = sessions.find((item) => sessionValue(item) === picked);
  function cancel() {
    setPicked("");
    onCancel();
  }
  const sourceSession =
    source && sessions.find(({ id }) => id === source.sessionId);
  if (!session && !source && !picking) return null;
  return (
    <div className="space-y-1 px-2 pb-1 text-xs text-muted-foreground">
      {source && (
        <p className="flex min-w-0 flex-wrap items-center gap-x-1">
          <HoverCard
            content={`Session ${source.sessionId} · Message ${source.itemId}`}
          >
            <span>From conversation</span>
          </HoverCard>
          {sourceSession && sourceSession.id !== session?.id && (
            <Button
              size="xs"
              variant="link"
              disabled={!canOpen}
              onClick={() => onOpen(sourceSession)}
            >
              Open source session
            </Button>
          )}
        </p>
      )}
      {session && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1">
          Linked session:
          <Button
            size="xs"
            variant="link"
            className="min-w-0 max-w-full"
            disabled={!canOpen}
            onClick={() => onOpen(session)}
          >
            <ExtendingText>{session.title}</ExtendingText>
          </Button>
        </div>
      )}
      {picking && (
        <form
          className="flex min-w-0 flex-wrap gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (!chosen) return;
            onLink(chosen);
            setPicked("");
          }}
        >
          <select
            ref={focusPicker}
            aria-label={`Choose a session for ${todo.title}`}
            className="h-7 min-w-0 flex-1 truncate rounded-md border border-input bg-background px-1 focus-visible:outline-ring"
            value={picked}
            onChange={(event) => setPicked(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                cancel();
              }
            }}
          >
            <option value="" disabled>
              Choose a session…
            </option>
            {sessions.map((item) => (
              <option key={sessionValue(item)} value={sessionValue(item)}>
                {item.title}
                {item.root !== item.mainRoot
                  ? ` · ${displayPath(item.root)}`
                  : ""}
              </option>
            ))}
          </select>
          <Button size="sm" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
          <Button size="sm" type="submit" disabled={!chosen}>
            Link
          </Button>
        </form>
      )}
      {suggestDone && (
        <div className="flex flex-wrap items-center gap-x-1" role="status">
          Linked session finished its reply.
          <Button size="xs" variant="outline" onClick={onDone}>
            Mark done
          </Button>
        </div>
      )}
    </div>
  );
}
