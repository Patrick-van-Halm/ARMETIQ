import type { MentionCheckout } from "../conversation/use-mention-sessions";
import { remoteFolder } from "../display-path";
import { desktopPreferences } from "../settings/desktop-preferences";
import { favoriteFolders, recentFolders } from "../workspace/recent-folders";
import type { CheckoutSessions, Workspace } from "./pi-events";
import type { Model, SessionView } from "./pi-workspace-state";
import { backgroundSessionTitle } from "./session-list-cache";

type OtherWorkspaceSession = {
  id: string;
  processId: string;
  title: string;
  view: SessionView;
};

export type OtherWorkspace = {
  workspace: Workspace;
  sessions: (OtherWorkspaceSession & { workspace: Workspace })[];
};

export function canCloseOneOff(view: SessionView): boolean {
  return (
    Boolean(view.session && (view.session.ready || !view.session.connected)) &&
    !view.unread &&
    !view.run &&
    !view.compacting &&
    !view.dialogs.length &&
    !view.providerAuth
  );
}

/** One-off sessions and open sessions that need attention in other workspaces. */
export function otherWorkspaceSessions(
  state: Model,
  background: Map<string, SessionView>,
  sessionWorkspaces: Map<string, Workspace>,
  checkoutLists: Map<string, CheckoutSessions[]>,
) {
  const groups = new Map<string, OtherWorkspace>();
  const oneOffs: OtherWorkspaceSession[] = [];
  const views = state.workspace
    ? background.values()
    : [state, ...background.values()];
  for (const view of views) {
    const session = view.session;
    if (!session || session.setup) continue;
    const workspace = sessionWorkspaces.get(session.processId);
    if (!workspace) {
      const prompt = view.items.find(
        (item) => item.kind === "message" && item.role === "user",
      );
      oneOffs.push({
        id: session.id,
        processId: session.processId,
        title:
          (prompt?.kind === "message" && prompt.text.trim().slice(0, 100)) ||
          "One-off session",
        view,
      });
      continue;
    }
    if (workspace.mainRoot === state.workspace?.mainRoot) continue;
    if (!view.run && !view.compacting && !view.unread && !view.dialogs.length)
      continue;
    const title = backgroundSessionTitle(
      checkoutLists.get(workspace.mainRoot),
      workspace.root,
      view,
    );
    const group = groups.get(workspace.mainRoot) ?? { workspace, sessions: [] };
    group.sessions.push({
      workspace,
      id: session.id,
      processId: session.processId,
      title,
      view,
    });
    groups.set(workspace.mainRoot, group);
  }
  return { groups: [...groups.values()], oneOffs };
}

const checkoutKey = (mainRoot: string) =>
  `armetiq:remote-checkouts:${mainRoot}`;

function checkoutRoots(checkouts: CheckoutSessions[], mainRoot: string) {
  return checkouts
    .filter(
      ({ root, worktreeAction }) =>
        root !== mainRoot && worktreeAction !== "cleanup",
    )
    .map(({ root }) => root);
}

/** Remember remote worktrees so their mirrored conversations are discoverable offline. */
export function rememberRemoteCheckouts(
  workspace: Workspace,
  checkouts: CheckoutSessions[],
) {
  if (!remoteFolder(workspace.mainRoot)) return;
  const key = checkoutKey(workspace.mainRoot);
  const value = JSON.stringify(checkoutRoots(checkouts, workspace.mainRoot));
  if (desktopPreferences.read(key) !== value)
    desktopPreferences.write(key, value);
}

function savedCheckoutRoots(mainRoot: string): string[] {
  try {
    const value: unknown = JSON.parse(
      desktopPreferences.read(checkoutKey(mainRoot)) ?? "[]",
    );
    return Array.isArray(value)
      ? value.filter((root): root is string => typeof root === "string")
      : [];
  } catch {
    return [];
  }
}

/** Repository checkouts whose sessions can be mentioned. Stacks are listed by the backend. */
export function mentionCheckouts(
  state: Model,
  checkoutLists: Map<string, CheckoutSessions[]>,
): MentionCheckout[] {
  const folders = new Set([...recentFolders(), ...favoriteFolders()]);
  const current = state.workspace;
  if (current && !current.stackName) folders.add(current.mainRoot);
  return [...folders].flatMap((mainRoot) => {
    const checkouts = checkoutLists.get(mainRoot);
    const roots = new Set([
      mainRoot,
      ...(checkouts
        ? checkoutRoots(checkouts, mainRoot)
        : savedCheckoutRoots(mainRoot)),
    ]);
    if (current?.mainRoot === mainRoot) roots.add(current.root);
    return [...roots].map((root) => ({ root, mainRoot }));
  });
}
