import type { CheckoutSessions } from "../../engine/pi-events";
import type { usePiWorkspace } from "../../engine/use-pi-workspace";

function conversationDateGroup(today: Date, changedAt: number) {
  const midnight = new Date(today);
  midnight.setHours(0, 0, 0, 0);
  if (changedAt >= midnight.getTime()) return "Today";
  midnight.setDate(midnight.getDate() - 1);
  if (changedAt >= midnight.getTime()) return "Yesterday";
  midnight.setDate(midnight.getDate() - 6);
  if (changedAt >= midnight.getTime()) return "Previous 7 days";
  return "Older";
}

function conversationGroup(
  row: {
    item: { id: string };
    blank: boolean;
    priority: number;
    changedAt: number;
  },
  today: Date,
  pins: readonly string[],
  archived: boolean,
) {
  if (!archived && row.priority < 3) return row.blank ? "" : "In progress";
  if (pins.includes(row.item.id)) return "Pinned";
  return conversationDateGroup(today, row.changedAt);
}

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

export function groupedSidebarSessions(
  sessions: ReturnType<typeof visibleSessions>,
  today: Date,
  pins: readonly string[],
  archived: boolean,
) {
  const groups = new Map<string, typeof sessions>();
  for (const row of sessions) {
    const label = conversationGroup(row, today, pins, archived);
    const group = groups.get(label);
    if (group) group.push(row);
    else groups.set(label, [row]);
  }
  return [
    "",
    "In progress",
    "Pinned",
    "Today",
    "Yesterday",
    "Previous 7 days",
    "Older",
  ].flatMap((label) => {
    const group = groups.get(label);
    if (!group) return [];
    return group.map((row, index) => ({
      ...row,
      heading: index === 0 ? label : "",
      groupSize: group.length,
    }));
  });
}
