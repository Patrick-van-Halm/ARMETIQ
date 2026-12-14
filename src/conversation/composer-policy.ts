export function canPersistConversation(
  workspace: object | null | undefined,
  session: { temporary: boolean; setup: boolean } | null | undefined,
) {
  // One-off sessions have no workspace, even when their temporary flag is false.
  return Boolean(workspace && session && !session.temporary && !session.setup);
}

export function hasComposerContent(text: string, imageCount: number) {
  return Boolean(text.trim() || imageCount);
}

/**
 * Steps through earlier prompts with the arrow keys. `current` is the prompt being shown
 * (null for the live draft); returns the new position, where `prompts.length` is the draft.
 */
export function nextHistoryIndex(
  current: number | null,
  key: "ArrowUp" | "ArrowDown",
  count: number,
) {
  if (current === null) return count - 1;
  return Math.max(0, Math.min(count, current + (key === "ArrowUp" ? -1 : 1)));
}

export function isComposerSendKey(
  event: {
    key: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    nativeEvent: { isComposing: boolean };
  },
  modifiedEnter: boolean,
) {
  return (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.nativeEvent.isComposing &&
    Boolean(event.ctrlKey || event.metaKey) === modifiedEnter
  );
}
