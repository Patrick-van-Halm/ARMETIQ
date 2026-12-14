import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useToast } from "../../components/ui/toast";
import { canChangeSession } from "../../engine/pi-workspace-state";
import type { usePiWorkspace } from "../../engine/use-pi-workspace";
import { isDialogOpen } from "../../lib/modal";
import {
  conversationHistoryEvent,
  isConversationHistoryAction,
} from "./history-events";
import {
  type ConversationTarget,
  historyLimit,
  markVisited,
  pinnedConversations,
  toggleConversationPin,
} from "./history-state";

export type HistoryMode = "search" | "recent" | "archived";

export function useConversationNavigation(
  pi: ReturnType<typeof usePiWorkspace>,
  blocked: boolean,
) {
  const toast = useToast();
  const [mode, setMode] = useState<HistoryMode | null>(null);
  const [pins, setPins] = useState(pinnedConversations);
  const timeline = useRef<ConversationTarget[]>([]);
  const closed = useRef<ConversationTarget[]>([]);
  const index = useRef(-1);
  const navigating = useRef(false);
  const { workspace, session, operation, checkouts } = pi.state;
  const root = workspace?.root;
  const mainRoot = workspace?.mainRoot;
  const stackName = workspace?.stackName ?? null;
  const id = session?.setup ? undefined : session?.id;
  const summary = checkouts
    .find((checkout) => checkout.root === root)
    ?.sessions.find((item) => item.id === id);
  const saved = summary && !summary.empty;

  useEffect(() => {
    if (!id || !root || !mainRoot || operation || !saved) return;
    markVisited(id);
    if (navigating.current || timeline.current[index.current]?.id === id)
      return;
    timeline.current = [
      ...timeline.current.slice(0, index.current + 1),
      { id, root, mainRoot, stackName },
    ].slice(-historyLimit);
    index.current = timeline.current.length - 1;
  }, [id, root, mainRoot, stackName, operation, saved]);

  async function open(target: ConversationTarget) {
    const failure = await pi.openSavedSession(
      target.id,
      target.root,
      target.mainRoot,
      target.stackName,
    );
    if (pi.readState().session?.id === target.id) {
      setMode(null);
      return true;
    }
    toast.show({
      id: "history-open",
      tone: "error",
      message: failure ?? "Could not open this conversation.",
    });
    return false;
  }

  async function close(target: ConversationTarget) {
    const failure = await pi.closeSavedSession(target.root, target.id);
    if (!failure) {
      closed.current = [
        ...closed.current.filter(({ id }) => id !== target.id),
        target,
      ].slice(-historyLimit);
    }
    return failure;
  }

  const onAction = useEffectEvent((event: Event) => {
    if (!isConversationHistoryAction(event) || blocked || isDialogOpen())
      return;
    const action = event.detail;
    if (action === "search" || action === "recent") {
      setMode(action);
      return;
    }
    if (navigating.current || !canChangeSession(pi.readState())) return;
    if (action === "reopen") {
      const target = closed.current.at(-1);
      if (target)
        void open(target).then((opened) => {
          if (opened)
            closed.current = closed.current.filter(
              ({ id }) => id !== target.id,
            );
        });
      return;
    }
    const next = index.current + (action === "back" ? -1 : 1);
    const target = timeline.current[next];
    if (!target) return;
    navigating.current = true;
    void open(target)
      .then((opened) => {
        if (opened) index.current = next;
      })
      .finally(() => {
        navigating.current = false;
      });
  });
  useEffect(() => {
    window.addEventListener(conversationHistoryEvent, onAction);
    return () => window.removeEventListener(conversationHistoryEvent, onAction);
  }, []);

  return {
    mode,
    setMode,
    pins,
    togglePin: (id: string) => setPins(toggleConversationPin(id)),
    close,
    open,
  };
}

export type ConversationNavigation = ReturnType<
  typeof useConversationNavigation
>;
