import { Archive, Pin, Trash2 } from "lucide-react";
import {
  Fragment,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { HoverCard } from "@/components/ui/hover-card";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Modal } from "../components/ui/modal";
import { useToast } from "../components/ui/toast";
import { type CheckoutSessions, errorText } from "../engine/pi-events";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import {
  groupedSidebarSessions,
  visibleSessions,
} from "./history/history-groups";
import { exportConversations } from "./history/history-state";
import { RenameConversationDialog } from "./history/rename-conversation-dialog";
import type { ConversationNavigation } from "./history/use-conversation-navigation";
import { SessionRow } from "./session-row";

export function CheckoutSessionList({
  pi,
  checkout,
  today,
  archived,
  shiftHeld,
  history,
  onRowRemoved,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  checkout: CheckoutSessions;
  today: Date;
  archived: boolean;
  shiftHeld: boolean;
  history: ConversationNavigation;
  onRowRemoved: () => void;
}) {
  const { state } = pi;
  const current = checkout.root === state.workspace?.root;
  const session = current && !state.session?.setup ? state.session : null;
  const canSwitch = canChangeSession(state);
  // Starting a session briefly blocks switching; keep the latest click and
  // switch once it finishes instead of dropping it.
  const switchPending =
    state.operation === "start" || state.operation === "settings";
  const queued = useRef<string | null>(null);
  useEffect(() => {
    const id = queued.current;
    if (!id || !canSwitch) return;
    queued.current = null;
    if (session?.id !== id) void pi.startSession(id, checkout.root);
  }, [canSwitch, session?.id, pi, checkout.root]);
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const changing = state.operation === "session-history";
  const sessions = groupedSidebarSessions(
    visibleSessions(checkout, pi, session?.id, archived),
    today,
    history.pins,
    archived,
  );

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
        <ul className="mt-1 ml-3 space-y-0.5">
          {sessions.map(
            (
              { item, view, blank, changedAt, heading, groupSize },
              position,
            ) => {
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
              const rename =
                !blank && !item.empty
                  ? () => setRenaming({ id: item.id, label })
                  : undefined;
              const historyKey = { checkout: checkout.root, id: item.id };
              const workspace = state.workspace;
              const pinned = history.pins.includes(item.id);
              const actions = item.empty
                ? []
                : [
                    ...(rename
                      ? [{ label: "Rename (F2)", onSelect: rename }]
                      : []),
                    {
                      label: pinned ? "Unpin conversation" : "Pin conversation",
                      onSelect: () => history.togglePin(item.id),
                    },
                    ...(archived
                      ? [
                          {
                            label: "Restore conversation",
                            onSelect: () =>
                              void change(item.id, "restore", label),
                            disabled,
                          },
                        ]
                      : []),
                    ...(!archived && workspace && view?.session?.connected
                      ? [
                          {
                            label: "Close without archiving",
                            disabled,
                            onSelect: () => {
                              void history
                                .close({
                                  id: item.id,
                                  root: checkout.root,
                                  mainRoot: workspace.mainRoot,
                                  stackName: workspace.stackName ?? null,
                                })
                                .then((error) => {
                                  if (error) setError(error);
                                });
                            },
                          },
                        ]
                      : []),
                    {
                      label: "Export Markdown…",
                      onSelect: () => {
                        void exportConversations([historyKey]).catch(
                          (error: unknown) =>
                            setError(
                              errorText(
                                error,
                                "Could not export the conversation.",
                              ),
                            ),
                        );
                      },
                    },
                  ];
              const shortcuts = `${rename ? "F2 " : ""}${archived ? "Shift+Delete" : "Delete Shift+Delete"}`;
              const requestDelete = () => {
                setDeleteError(null);
                setDeleting({ id: item.id, label });
              };
              const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
                if (
                  rename &&
                  event.key === "F2" &&
                  !event.repeat &&
                  !event.altKey &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.shiftKey
                ) {
                  event.preventDefault();
                  rename();
                  return;
                }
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
                <Fragment key={item.id}>
                  {heading && (
                    <li
                      className={`flex items-center gap-1.5 px-2 pb-1 text-xs font-semibold text-foreground/80 ${position ? "pt-4" : "pt-1"}`}
                    >
                      {heading === "Pinned" && (
                        <Pin aria-hidden="true" className="size-3 shrink-0" />
                      )}
                      <span className="shrink-0">{heading}</span>
                      <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
                        {groupSize}
                      </span>
                      <span
                        aria-hidden="true"
                        className="h-px min-w-2 flex-1 bg-border"
                      />
                      {heading === "In progress" && (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse"
                        />
                      )}
                    </li>
                  )}
                  <li className="group/session flex min-w-0 items-center gap-0.5">
                    <SessionRow
                      active={active}
                      archived={archived}
                      label={label}
                      // Show the sort key so displayed times always match the row order.
                      timestamp={
                        item.lastMessageAt || view?.lastMessageAt
                          ? changedAt
                          : null
                      }
                      today={today}
                      position={position}
                      dialog={archived ? undefined : view?.dialogs[0]}
                      busy={!archived && Boolean(view?.run)}
                      unread={!archived && Boolean(view?.unread)}
                      disabled={!canSwitch && !switchPending}
                      shortcuts={disabled ? undefined : shortcuts}
                      onKeyDown={onKeyDown}
                      onRename={rename}
                      pinned={pinned}
                      actions={actions}
                      transcript={
                        item.empty
                          ? undefined
                          : { checkout: checkout.root, id: item.id }
                      }
                      // Archived sessions open as-is; typing a draft restores them.
                      onClick={() => {
                        if (!canSwitch) queued.current = item.id;
                        else if (active && session?.connected)
                          document
                            .getElementById("prompt")
                            ?.focus({ preventScroll: true });
                        else void pi.startSession(item.id, checkout.root);
                      }}
                    />
                    {archived && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 shrink-0 px-1.5"
                        disabled={disabled}
                        onClick={() => void change(item.id, "restore", label)}
                      >
                        Restore
                      </Button>
                    )}
                    <HoverCard
                      content={
                        showDelete
                          ? `Delete\n${archived ? "Shift+Delete" : "Shift-click or Shift+Delete"}`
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
                        className={`size-6 focus-visible:ring-inset focus-visible:ring-offset-0 [&_svg]:size-3.5 ${showDelete ? "hover:text-destructive" : ""} ${actionVisibility}`}
                      >
                        {showDelete ? (
                          <Trash2 aria-hidden="true" />
                        ) : (
                          <Archive aria-hidden="true" />
                        )}
                      </Button>
                    </HoverCard>
                  </li>
                </Fragment>
              );
            },
          )}
        </ul>
      )}
      {renaming && (
        <RenameConversationDialog
          target={{ checkout: checkout.root, id: renaming.id }}
          title={renaming.label}
          onClose={() => setRenaming(null)}
          onSaved={() => {
            setRenaming(null);
            void pi.refreshSessions();
          }}
        />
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
