import type { CheckoutSessions, Workspace } from "./pi-events";
import type { SessionView } from "./pi-workspace-state";

export function createSessionListRefreshes() {
  let latestDiscovery: Promise<void> | undefined;
  const discoveries = new Map<string, Promise<void>>();
  const checkouts = new Map<string, symbol>();

  return {
    discover(
      mainRoot: string,
      refresh: (isCurrent: () => boolean) => Promise<void>,
    ) {
      const done: Promise<void> = Promise.resolve().then(() =>
        refresh(() => latestDiscovery === done),
      );
      latestDiscovery = done;
      discoveries.set(mainRoot, done);
      return done;
    },
    async refreshCheckout<T>(
      { mainRoot, root }: Workspace,
      load: () => Promise<T>,
      apply: (result: T) => void,
    ) {
      const request = Symbol();
      checkouts.set(root, request);
      try {
        while (checkouts.get(root) === request) {
          const discovery = discoveries.get(mainRoot);
          if (discovery) await discovery;
          if (checkouts.get(root) !== request) return;
          if (discovery !== discoveries.get(mainRoot)) continue;
          const result = await load();
          // Discovery owns checkout membership. Re-read if it raced this snapshot.
          if (discovery !== discoveries.get(mainRoot)) continue;
          if (checkouts.get(root) === request) apply(result);
          return;
        }
      } finally {
        if (checkouts.get(root) === request) checkouts.delete(root);
      }
    },
  };
}

export function withCheckoutSessions(
  cached: CheckoutSessions[] = [],
  { root, branch }: Workspace,
  sessions: CheckoutSessions["sessions"],
) {
  if (!cached.some((item) => item.root === root))
    return [...cached, { root, branch, sessions }];
  return cached.map((item) =>
    item.root === root && item.worktreeAction !== "cleanup"
      ? { ...item, sessions }
      : item,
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
