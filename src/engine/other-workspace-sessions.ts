import type { MentionCheckout } from "../conversation/use-mention-sessions";
import { favoriteFolders, recentFolders } from "../workspace/recent-folders";
import type { CheckoutSessions, Workspace } from "./pi-events";
import type { Model, SessionView } from "./pi-workspace-state";

type OtherWorkspaceSession = {
  id: string;
  processId: string;
  title: string;
  view: SessionView;
};

export type OtherWorkspace = {
  workspace: Workspace;
  sessions: OtherWorkspaceSession[];
};

/** Open sessions in other workspaces that are working, unread or waiting for an answer. */
export function otherWorkspaceSessions(
  state: Model,
  background: Map<string, SessionView>,
  sessionWorkspaces: Map<string, Workspace>,
  checkoutLists: Map<string, CheckoutSessions[]>,
): OtherWorkspace[] {
  const groups = new Map<string, OtherWorkspace>();
  for (const view of background.values()) {
    const session = view.session;
    if (!session || session.setup) continue;
    if (!view.run && !view.unread && !view.dialogs.length) continue;
    const workspace = sessionWorkspaces.get(session.processId);
    if (!workspace || workspace.mainRoot === state.workspace?.mainRoot)
      continue;
    const title =
      checkoutLists
        .get(workspace.mainRoot)
        ?.find(({ root }) => root === workspace.root)
        ?.sessions.find(({ id }) => id === session.id)
        ?.title.trim() || "Untitled session";
    const group = groups.get(workspace.root) ?? { workspace, sessions: [] };
    group.sessions.push({
      id: session.id,
      processId: session.processId,
      title,
      view,
    });
    groups.set(workspace.root, group);
  }
  return [...groups.values()];
}

/**
 * Checkouts whose sessions can be mentioned: recent and favorite folders, including WSL and
 * SSH ones, plus their checkouts listed this run. Stacks are left out.
 */
export function mentionCheckouts(
  state: Model,
  checkoutLists: Map<string, CheckoutSessions[]>,
): MentionCheckout[] {
  const folders = new Set([...recentFolders(), ...favoriteFolders()]);
  const current = state.workspace;
  const lists = new Map(checkoutLists);
  if (current && !current.stackName) {
    folders.add(current.mainRoot);
    lists.set(current.mainRoot, state.checkouts);
  }
  const found = [...folders].map((root) => ({ root, mainRoot: root }));
  for (const [mainRoot, checkouts] of lists)
    if (folders.has(mainRoot))
      for (const { root } of checkouts)
        if (root !== mainRoot) found.push({ root, mainRoot });
  return found;
}
