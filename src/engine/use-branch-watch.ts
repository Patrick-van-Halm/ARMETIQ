import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import type { Model } from "./pi-workspace-state";

/** Updates the open checkout's branch when Git switches it outside ARMETIQ, such as in a terminal. */
export function useBranchWatch(
  root: string | undefined,
  update: (reduce: (state: Model) => Model) => void,
  refreshSessions: (showLoading?: boolean) => Promise<void>,
  refreshFiles: () => void,
  stack: boolean,
) {
  useEffect(() => {
    if (!root) return;
    let active = true;
    const sync = async () => {
      if (stack) return;
      const branch = await invoke<string | null>("workspace_branch", { root });
      let changed = false;
      update((state) => {
        const workspace = state.workspace;
        if (!active || workspace?.root !== root || workspace.branch === branch)
          return state;
        changed = true;
        return { ...state, workspace: { ...workspace, branch } };
      });
      // The sidebar lists each checkout's branch too.
      if (changed) await refreshSessions(false);
    };
    const unlisten = listen<string>("workspace-branch-changed", (event) => {
      if (!active || event.payload !== root) return;
      refreshFiles();
      sync().catch(() => undefined);
    });
    unlisten
      .then(() => invoke("watch_branch"))
      // HEAD may have moved before the watch started.
      .then(sync)
      .catch(() => undefined);
    return () => {
      active = false;
      unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, [root, update, refreshSessions, refreshFiles, stack]);
}
