import { invoke } from "@tauri-apps/api/core";
import { type CheckoutSessions, errorText } from "../engine/pi-events";
import { canChangeSession, type Model } from "../engine/pi-workspace-state";
import { saveWorktreeLabel } from "./worktree-settings";

export type WorktreeRemoval = {
  root: string;
  path: string;
  label: string;
  action: NonNullable<CheckoutSessions["worktreeAction"]>;
  branch?: string | null;
  /** Saved sessions in the checkout, for the removal summary. */
  sessions?: number;
};

type WorktreeRemovalOptions = { clearConversations: boolean; force: boolean };
type WorktreeRemovalOutcome =
  | { status: "removed"; warning: string | null }
  | { status: "needsForce"; message: string };

export type WorktreeEdit = {
  root: string;
  branch: string;
  folder: string;
  label: string;
  /** Present when the worktree can also be deleted from the edit dialog. */
  removal?: WorktreeRemoval | undefined;
};
export type StackWorktreeMember = { index: number; base: string };
type WorktreeNames = {
  name: string;
  branch: string;
  prefix: string;
  stackSelection?:
    | { checkout: string; members: StackWorktreeMember[] }
    | undefined;
};

export function worktreeActions(
  readState: () => Model,
  update: (reduce: (state: Model) => Model) => void,
  refreshSessions: (showLoading: boolean) => Promise<void>,
) {
  return {
    saveWorktree: (names: WorktreeNames, edit?: WorktreeEdit) =>
      saveWorktree(names, edit, readState, update, refreshSessions),
    removeWorktree: (
      target: WorktreeRemoval,
      options: WorktreeRemovalOptions,
    ) => removeWorktree(target, options, readState, update, refreshSessions),
  };
}

async function saveWorktree(
  names: WorktreeNames,
  edit: WorktreeEdit | undefined,
  readState: () => Model,
  update: (reduce: (state: Model) => Model) => void,
  refreshSessions: (showLoading: boolean) => Promise<void>,
) {
  const state = readState();
  if (!state.workspace || !canChangeSession(state))
    return { error: "Wait for the current action to finish and try again." };
  update((s) => ({ ...s, operation: "worktree" }));
  try {
    let root: string;
    if (edit) {
      root = edit.root;
      const renamed = await invoke<string>("rename_worktree", {
        root: edit.root,
        branch: edit.branch,
        name: `${names.prefix}${names.branch}`,
      });
      const workspace = readState().workspace;
      if (workspace?.root === edit.root)
        update((s) => ({
          ...s,
          workspace: { ...workspace, branch: renamed },
        }));
    } else {
      root = await invoke<string>("create_worktree", names);
    }
    await refreshSessions(false);
    return { root };
  } catch (error) {
    if (!edit) await refreshSessions(false);
    return { error: errorText(error, "Could not save the worktree.") };
  } finally {
    update((s) => ({ ...s, operation: null }));
  }
}

async function removeWorktree(
  { root, action, branch }: WorktreeRemoval,
  options: WorktreeRemovalOptions,
  readState: () => Model,
  update: (reduce: (state: Model) => Model) => void,
  refreshSessions: (showLoading: boolean) => Promise<void>,
): Promise<WorktreeRemovalOutcome | { status: "blocked"; message: string }> {
  const state = readState();
  if (
    !state.workspace ||
    !canChangeSession(state) ||
    state.removingWorktrees.includes(root)
  )
    return {
      status: "blocked",
      message: "Wait for the current action to finish and try again.",
    };
  update((s) => ({ ...s, removingWorktrees: [...s.removingWorktrees, root] }));
  try {
    const result = await invoke<WorktreeRemovalOutcome>("remove_worktree", {
      root,
      cleanup: action === "cleanup",
      expectedBranch: branch,
      ...options,
    });
    if (result.status === "needsForce") return result;
    saveWorktreeLabel(root, "", "");
    update((s) => ({
      ...s,
      checkouts: s.checkouts.filter((checkout) => checkout.root !== root),
    }));
    return result;
  } catch (error) {
    return {
      status: "blocked",
      message: errorText(error, "Could not remove the worktree."),
    };
  } finally {
    update((s) => ({
      ...s,
      removingWorktrees: s.removingWorktrees.filter((item) => item !== root),
    }));
    if (readState().workspace?.mainRoot === state.workspace.mainRoot)
      void refreshSessions(false);
  }
}
