import { Archive, Trash2 } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { RevealLabel } from "@/components/ui/reveal-label";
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
      lastUserMessageAt: null,
      empty: true,
      archived: false,
    });
  }

  return summaries
    .flatMap((item) => {
      if (item.archived !== archived) return [];
      const view = pi.getSessionView(item.id);
      const active = item.id === activeId;
      const blank =
        item.empty &&
        !view?.draft.trim() &&
        !view?.draftImages.length &&
        !view?.unread &&
        !view?.dialogs.length &&
        !view?.run &&
        !view?.items.length &&
        !view?.queue.length;
      if (!archived && blank && !active) return [];
      // Order by my last send (including queues and steers), my last composer
      // edit, or the agent's last finished reply; selecting a session or progress
      // during a run must not reorder.
      const sentAt = Math.max(
        item.lastUserMessageAt ?? 0,
        view?.lastUserMessageAt ?? 0,
      );
      const changedAt = Math.max(
        sentAt,
        view?.draftedAt ?? 0,
        view?.run ? 0 : (view?.lastMessageAt ?? 0),
        view?.run ? 0 : (item.lastMessageAt ?? 0),
      );
      return [
        {
          item,
          view,
          blank,
          // New session, drafts, needs attention (working, waiting or unread), read.
          priority: blank
            ? 0
            : view?.draft.trim() || view?.draftImages.length
              ? 1
              : view?.run || view?.dialogs.length || view?.unread
                ? 2
                : 3,
          changedAt: changedAt || item.updatedAt,
        },
      ];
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
      tone: "success",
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
          {sessions.map(({ item, view, blank, changedAt }, position) => {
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
            // Locked icons stay at opacity 0 so lock and unlock never fade through disabled:opacity-50.
            // The active row's icon has no hover fade, so it shows and hides instantly.
            const actionVisibility = `${active ? "transition-colors" : ""} ${
              disabled
                ? "invisible disabled:opacity-0"
                : active
                  ? ""
                  : `opacity-0 group-hover/session:opacity-100 focus-visible:opacity-100 ${showDelete ? "group-has-[:focus-visible]/session:opacity-100" : ""}`
            }`;
            return (
              <li
                key={item.id}
                className="group/session flex min-w-0 items-center gap-0.5"
              >
                <SessionRow
                  active={active}
                  archived={archived}
                  label={label}
                  // Show the sort key so displayed times always match the row order.
                  timestamp={
                    item.lastMessageAt || view?.lastMessageAt ? changedAt : null
                  }
                  today={today}
                  position={position}
                  waiting={!archived && Boolean(view?.dialogs.length)}
                  busy={!archived && Boolean(view?.run)}
                  unread={!archived && Boolean(view?.unread)}
                  disabled={!canSwitch || (active && session?.connected)}
                  shortcuts={disabled ? undefined : shortcuts}
                  onKeyDown={onKeyDown}
                  transcript={
                    item.empty
                      ? undefined
                      : { checkout: checkout.root, id: item.id }
                  }
                  // Archived sessions open as-is; typing a draft restores them.
                  onClick={() => void pi.startSession(item.id, checkout.root)}
                />
                <HoverCard
                  content={
                    showDelete
                      ? undefined
                      : `${actionLabel} (Delete)\nPermanently delete: Shift-click or Shift+Delete`
                  }
                  side="left"
                  align="center"
                >
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={actionLabel}
                    aria-keyshortcuts={shortcuts}
                    disabled={disabled}
                    onKeyDown={onKeyDown}
                    onClick={(event) => {
                      if (archived || event.shiftKey) requestDelete();
                      else void change(item.id, "archive", label);
                    }}
                    className={`group/reveal relative hover:z-10 focus-visible:z-10 size-6 focus-visible:ring-inset focus-visible:ring-offset-0 [&_svg]:size-3.5 ${showDelete ? "hover:text-destructive" : ""} ${actionVisibility}`}
                  >
                    {showDelete && (
                      <RevealLabel className="pr-9">
                        Delete{" "}
                        <span className="font-normal text-muted-foreground">
                          {archived
                            ? "Shift+Delete"
                            : "Shift-click or Shift+Delete"}
                        </span>
                      </RevealLabel>
                    )}
                    {showDelete ? (
                      <Trash2 aria-hidden="true" className="relative" />
                    ) : (
                      <Archive aria-hidden="true" className="relative" />
                    )}
                  </Button>
                </HoverCard>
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
