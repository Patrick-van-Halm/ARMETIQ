import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffectEvent, useLayoutEffect } from "react";
import { flushAllComposers } from "../engine/composer-recovery";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import {
  flushDesktopPreferences,
  hasUnsavedDesktopPreferences,
} from "../settings/desktop-preferences";
import { hasUnsavedFiles } from "../workspace/files/file-draft";
import { flushFileStorage } from "../workspace/files/file-storage";

export function useWindowLifecycle(pi: ReturnType<typeof usePiWorkspace>) {
  const hasRunningSessions = useEffectEvent(() => pi.hasRunningSessions());

  // Start collecting counts before terminal panes publish their passive effects.
  useLayoutEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const terminals = new Map<string, number>();
    const onTerminalCount = (event: Event) => {
      const { root, count } = (
        event as CustomEvent<{ root: string; count: number }>
      ).detail;
      if (count > 0) terminals.set(root, count);
      else terminals.delete(root);
    };
    window.addEventListener("armetiq:terminal-count", onTerminalCount);

    const unlisten = listen<string>(
      "armetiq:close-requested",
      ({ payload: requestId }) => {
        if (!active) return;
        void Promise.all([
          flushAllComposers(),
          flushFileStorage(),
          flushDesktopPreferences(),
        ])
          .then(([saved, filesSaved]) =>
            invoke("resolve_window_close", {
              unsavedDrafts:
                !saved || !filesSaved || hasUnsavedDesktopPreferences(),
              requestId,
              agentsRunning: hasRunningSessions(),
              terminalsRunning: terminals.size > 0,
              unsavedFiles: hasUnsavedFiles(),
            }),
          )
          .catch((error: unknown) => {
            console.error("Could not close ARMETIQ:", error);
          });
      },
      { target: { kind: "WebviewWindow", label: "main" } },
    );

    void unlisten
      .then(() => active && invoke<boolean>("window_lifecycle_ready"))
      .then((uncleanExit) => {
        if (active && uncleanExit) {
          window.dispatchEvent(new Event("armetiq:recover"));
        }
      })
      .catch((error: unknown) => {
        console.error("Could not start ARMETIQ window recovery:", error);
      });

    return () => {
      active = false;
      window.removeEventListener("armetiq:terminal-count", onTerminalCount);
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, []);
}
