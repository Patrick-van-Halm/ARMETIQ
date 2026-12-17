import type { CheckoutSessions, Workspace } from "./pi-events";
import type { SessionView } from "./pi-workspace-state";

export function withCheckoutSessions(
  cached: CheckoutSessions[] = [],
  { root, branch }: Workspace,
  sessions: CheckoutSessions["sessions"],
) {
  if (!cached.some((item) => item.root === root))
    return [...cached, { root, branch, sessions }];
  return cached.map((item) =>
    item.root === root ? { ...item, sessions } : item,
  );
}

export function backgroundSessionTitle(
  cached: CheckoutSessions[] | undefined,
  root: string,
  view: SessionView,
) {
  const summary = cached
    ?.find((checkout) => checkout.root === root)
    ?.sessions.find((item) => item.id === view.session?.id);
  if (
    summary &&
    !summary.empty &&
    summary.title.trim() &&
    summary.title !== "Unsent draft"
  )
    return summary.title.trim();

  // Match the host's first-line fallback while the saved name is pending.
  const first = view.items.find(
    (item) => item.kind === "message" && item.role === "user",
  );
  const prompt = first?.kind === "message" ? first.text : view.run?.prompt;
  return (
    prompt?.trim().split(/\r?\n/, 1)[0]?.slice(0, 72) || "Untitled session"
  );
}
