import { useEffect } from "react";
import { isDialogOpen } from "@/lib/modal";
import type { CheckoutSessions } from "../engine/pi-events";
import { canChangeSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import {
  groupedSidebarSessions,
  visibleSessions,
} from "./history/history-groups";

export function useWorkspaceNavigation(
  pi: ReturnType<typeof usePiWorkspace>,
  checkouts: CheckoutSessions[],
  blocked: boolean,
  showArchived: boolean,
  today: Date,
  pins: readonly string[],
) {
  useEffect(() => {
    const { state } = pi;
    if (blocked || !canChangeSession(state) || !state.workspace) return;
    const active = checkouts.find(({ root }) => root === state.workspace?.root);
    if (!active) return;
    const activeId = state.session?.setup ? undefined : state.session?.id;

    const onKey = (event: KeyboardEvent) => {
      if (
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing ||
        event.defaultPrevented ||
        isDialogOpen()
      )
        return;
      if (event.key === "Tab") {
        event.preventDefault();
        if (event.repeat) return;
        const available = checkouts.filter(
          ({ worktreeAction }) => worktreeAction !== "cleanup",
        );
        if (available.length < 2) return;
        const next =
          available[(available.indexOf(active) + 1) % available.length];
        if (!next) return;
        const existing =
          visibleSessions(next, pi)[0]?.item ??
          next.sessions.find((session) => !session.archived);
        void pi.startSession(existing?.id, next.root, { temporary: !existing });
      } else if (
        !showArchived &&
        (event.key === "ArrowUp" || event.key === "ArrowDown")
      ) {
        event.preventDefault();
        // Ignore selection priority so moving between sessions doesn't reshuffle the shortcut order.
        const sessions = groupedSidebarSessions(
          visibleSessions(active, pi),
          today,
          pins,
          false,
        );
        const current = sessions.findIndex(({ item }) => item.id === activeId);
        const next =
          event.key === "ArrowDown"
            ? sessions[current + 1]
            : activeId
              ? sessions[current - 1]
              : sessions.at(-1);
        if (next) void pi.startSession(next.item.id, active.root);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pi, checkouts, blocked, showArchived, today, pins]);
}
