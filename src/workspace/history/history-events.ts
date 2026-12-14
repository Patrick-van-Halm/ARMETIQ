type ConversationHistoryAction =
  | "search"
  | "recent"
  | "back"
  | "forward"
  | "reopen";

export const conversationHistoryEvent = "armetiq:conversation-history";

export function requestConversationHistoryAction(
  action: ConversationHistoryAction,
) {
  window.dispatchEvent(
    new CustomEvent(conversationHistoryEvent, { detail: action }),
  );
}

export function isConversationHistoryAction(
  event: Event,
): event is CustomEvent<ConversationHistoryAction> {
  return (
    event instanceof CustomEvent &&
    (event.detail === "search" ||
      event.detail === "recent" ||
      event.detail === "back" ||
      event.detail === "forward" ||
      event.detail === "reopen")
  );
}
