import { Archive, Trash2 } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Modal } from "../components/ui/modal";
import { useToast } from "../components/ui/toast";
import type { CheckoutSessions } from "../engine/pi-events";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { SessionRow } from "./session-row";

export function visibleSessions(
  checkout: CheckoutSessions,
  pi: Pick<ReturnType<typeof usePiWorkspace>, "getSessionView">,
  activeId?: string,
  archived = false,
) {
  const summaries = checkout.sessions.slice();
  if (!archived && activeId && !summaries.some(({ id }) => id === activeId)) {
    summaries.push({
      id: activeId,
      title: "Untitled session",
      updatedAt: 0,
      lastMessageAt: null,
      empty: true,
      archived: false,
    });
  }

  return summaries
    .flatMap((item) => {
      if (item.archived !== archived) return [];
      const view = pi.getSessionView(item.id);
      const active = item.id === activeId;
      const draft = Boolean(view?.draft.trim() || view?.draftImages.length);
      const attention = Boolean(view?.unread || view?.dialogs.length);
      const working = Boolean(view?.run);
      const blank =
        item.empty &&
        !draft &&
        !attention &&
        !working &&
        !view?.items.length &&
        !view?.queue.length;
      if (!archived && blank && !active) return [];
      const priority = blank
        ? 0
        : draft
          ? 1
          : attention
            ? 2
            : active || working
              ? 3
              : 4;
      // Log mtime moves with agent progress; while working, keep the send-time stamp.
      const changedAt =
        working && view?.lastActivityAt
          ? view.lastActivityAt
          : Math.max(item.updatedAt ?? 0, view?.lastActivityAt ?? 0);
      return [{ item, view, blank, priority, changedAt }];
    })
    .sort(
      (a, b) =>
        (archived ? 0 : a.priority - b.priority) || b.changedAt - a.changedAt,
    );
}

export function CheckoutSessionList({
  pi,
  checkout,
  today,
  archived,
  shiftHeld,
  onRowRemoved,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  checkout: CheckoutSessions;
  today: Date;
  archived: boolean;
  shiftHeld: boolean;
  onRowRemoved: () => void;
}) {
  const { state } = pi;
  const current = checkout.root === state.workspace?.root;
  const session = current && !state.session?.setup ? state.session : null;
  const canSwitch = canChangeSession(state);
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const changing = state.operation === "session-history";
  const sessions = visibleSessions(checkout, pi, session?.id, archived);

  async function change(
    id: string,
    action: "archive" | "restore",
    label: string,
  ) {
    setError(null);
    const message = await pi.changeSessionHistory(checkout.root, id, action);
    if (message) {
      setError(message);
      return;
    }
    onRowRemoved();
    toast.show({
      id: `session-history:${id}`,
      tone: "info",
      message: `${action === "archive" ? "Archived" : "Restored"} “${label}”.`,
      action: {
        label: "Undo",
        onClick: () => {
          toast.dismiss(`session-history:${id}`);
          void pi
            .changeSessionHistory(
              checkout.root,
              id,
              action === "archive" ? "restore" : "archive",
            )
            .then((failure) => {
              if (failure) setError(failure);
            });
        },
      },
    });
  }

  async function confirmDelete(id: string) {
    setDeleteError(null);
    const message = await pi.changeSessionHistory(checkout.root, id, "delete");
    if (message) setDeleteError(message);
    else {
      setDeleting(null);
      onRowRemoved();
    }
  }

  return (
    <>
      {error && <InlineError compact className="mt-1" message={error} />}
      {sessions.length > 0 && (
        <ul className="mt-1 ml-[0.9rem] space-y-0.5 border-l border-border pl-1.5">
          {sessions.map(({ item, view, blank }) => {
            const active = session?.id === item.id;
            const label = blank
              ? "New session"
              : item.empty
                ? "Untitled session"
                : item.title.trim() || "Untitled session";
            const disabled =
              !canSwitch ||
              Boolean(
                view?.run ||
                  view?.dialogs.length ||
                  (view?.session?.connected && !view.session.ready),
              );
            const shortcuts = archived ? "Shift+Delete" : "Delete Shift+Delete";
            const requestDelete = () => {
              setDeleteError(null);
              setDeleting({ id: item.id, label });
            };
            const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
              if (
                disabled ||
                event.key !== "Delete" ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey
              )
                return;
              event.preventDefault();
              if (event.repeat) return;
              if (event.shiftKey) requestDelete();
              else if (!archived) void change(item.id, "archive", label);
            };
            const showDelete = archived || shiftHeld;
            const actionLabel = showDelete
              ? `Delete ${label}`
              : `Archive ${label}`;
            // Same opacity mechanism for both icons so Shift swaps never animate a flash.
            const actionVisibility = disabled
              ? "invisible"
              : active
                ? ""
                : `opacity-0 group-hover/session:opacity-100 focus-visible:opacity-100 ${showDelete ? "group-has-[:focus-visible]/session:opacity-100" : ""}`;
            return (
              <li
                key={item.id}
                className="group/session flex min-w-0 items-center gap-0.5"
              >
                <SessionRow
                  active={active}
                  archived={archived}
                  label={label}
                  timestamp={view?.lastMessageAt ?? item.lastMessageAt}
                  today={today}
                  waiting={!archived && Boolean(view?.dialogs.length)}
                  busy={!archived && Boolean(view?.run)}
                  unread={!archived && Boolean(view?.unread)}
                  disabled={
                    !canSwitch ||
                    (archived ? disabled : active && session?.connected)
                  }
                  shortcuts={disabled ? undefined : shortcuts}
                  onKeyDown={onKeyDown}
                  onClick={() =>
                    archived
                      ? void change(item.id, "restore", label)
                      : void pi.startSession(item.id, checkout.root)
                  }
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={actionLabel}
                  aria-keyshortcuts={shortcuts}
                  title={
                    archived
                      ? `${actionLabel} (Shift+Delete)`
                      : shiftHeld
                        ? `${actionLabel} (Shift-click or Shift+Delete)`
                        : `${actionLabel} (Delete)\nPermanently delete: Shift-click or Shift+Delete`
                  }
                  disabled={disabled}
                  onKeyDown={onKeyDown}
                  onClick={(event) => {
                    if (archived || event.shiftKey) requestDelete();
                    else void change(item.id, "archive", label);
                  }}
                  className={`size-6 focus-visible:ring-inset focus-visible:ring-offset-0 [&_svg]:size-3.5 ${showDelete ? "hover:text-destructive" : ""} ${actionVisibility}`}
                >
                  {showDelete ? (
                    <Trash2 aria-hidden="true" />
                  ) : (
                    <Archive aria-hidden="true" />
                  )}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {deleting && (
        <Modal
          open
          title="Delete session?"
          onClose={() => setDeleting(null)}
          closeDisabled={changing}
          initialFocus="[data-cancel]"
          className="w-[min(29rem,calc(100%-2rem))]"
        >
          <div className="space-y-4 p-4">
            <p className="text-sm wrap-anywhere text-muted-foreground">
              Permanently delete{" "}
              <strong className="text-foreground">{deleting.label}</strong> and
              its conversation history? This can’t be undone.
            </p>
            {deleteError && <InlineError message={deleteError} />}
            <div className="flex flex-wrap justify-end gap-2">
              {!archived && (
                <Button
                  variant="ghost"
                  className="mr-auto"
                  disabled={!canSwitch}
                  onClick={() => {
                    setDeleting(null);
                    void change(deleting.id, "archive", deleting.label);
                  }}
                >
                  <Archive aria-hidden="true" /> Archive instead
                </Button>
              )}
              <Button
                data-cancel=""
                variant="ghost"
                disabled={changing}
                onClick={() => setDeleting(null)}
              >
                Cancel
              </Button>
              <Button
                variant="outline"
                className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={!canSwitch}
                onClick={() => void confirmDelete(deleting.id)}
              >
                {changing ? "Deleting…" : "Delete permanently"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
