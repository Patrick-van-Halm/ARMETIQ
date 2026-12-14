import { useEffect, useEffectEvent } from "react";

type ConversationAction =
  | "find"
  | "focus-composer"
  | "jump-latest"
  | "previous-message"
  | "next-message";

const eventName = "armetiq:conversation-action";

export function dispatchConversationAction(action: ConversationAction) {
  window.dispatchEvent(new CustomEvent(eventName, { detail: action }));
}

export function useConversationAction(
  onAction: (action: ConversationAction) => void,
) {
  const receive = useEffectEvent((event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const action: unknown = event.detail;
    if (
      action === "find" ||
      action === "focus-composer" ||
      action === "jump-latest" ||
      action === "previous-message" ||
      action === "next-message"
    )
      onAction(action);
  });
  useEffect(() => {
    window.addEventListener(eventName, receive);
    return () => window.removeEventListener(eventName, receive);
  }, []);
}
