import { claudeLimitReply } from "../engine/pi-events";
import type { Model, SessionView } from "../engine/pi-workspace-state";

export type TodoSession = {
  id: string;
  root: string;
  mainRoot: string;
  title: string;
};
export type TodoSessionLink = TodoSession & { since: number };

export function isTodoSessionLink(value: unknown): value is TodoSessionLink {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "root" in value &&
    typeof value.root === "string" &&
    "mainRoot" in value &&
    typeof value.mainRoot === "string" &&
    "title" in value &&
    typeof value.title === "string" &&
    "since" in value &&
    typeof value.since === "number" &&
    Number.isFinite(value.since)
  );
}

export function todoSessions({
  workspace,
  checkouts,
  session,
}: Model): TodoSession[] {
  if (!workspace) return [];
  const sessions = checkouts.flatMap(({ root, sessions }) =>
    sessions
      .filter((item) => !item.archived)
      .map(({ id, title }) => ({
        id,
        title: title.trim() || "Untitled session",
        root,
        mainRoot: workspace.mainRoot,
      })),
  );
  if (
    session?.ready &&
    !session.temporary &&
    !session.setup &&
    !sessions.some(({ id }) => id === session.id)
  ) {
    sessions.unshift({
      id: session.id,
      root: workspace.root,
      mainRoot: workspace.mainRoot,
      title: "Current session",
    });
  }
  return sessions;
}

// A fresh final reply is a prompt to review the todo, not evidence that it is done.
export function shouldSuggestDone(
  link: TodoSessionLink,
  view: SessionView | undefined,
) {
  if (
    !view ||
    view.run ||
    view.stopping ||
    view.error ||
    !view.session?.connected ||
    (view.notice &&
      (view.notice.urgent ||
        view.notice.message === "Run cancelled." ||
        view.notice.message === "Loop stopped.")) ||
    claudeLimitReply(view.items)
  )
    return false;
  for (let index = view.items.length - 1; index >= 0; index--) {
    const item = view.items[index];
    if (item?.kind !== "message") continue;
    return (
      item.role === "assistant" &&
      !item.progress &&
      (item.sentAt ?? view.lastMessageAt ?? 0) > link.since
    );
  }
  return false;
}
