import { useEffect, useEffectEvent } from "react";

type ConversationAction =
  | "find"
  | "focus-composer"
  | "jump-latest"
  | "previous-message"
  | "next-message"
  | "show-prompts"
  | "show-bookmarks"
  | "collapse-tools"
  | "toggle-timestamps";

const actions: readonly string[] = [
  "find",
  "focus-composer",
  "jump-latest",
  "previous-message",
  "next-message",
  "show-prompts",
  "show-bookmarks",
  "collapse-tools",
  "toggle-timestamps",
];
const isAction = (value: unknown): value is ConversationAction =>
  typeof value === "string" && actions.includes(value);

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
    if (isAction(action)) onAction(action);
  });
  useEffect(() => {
    window.addEventListener(eventName, receive);
    return () => window.removeEventListener(eventName, receive);
  }, []);
}
