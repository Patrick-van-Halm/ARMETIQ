import { useEffect, useEffectEvent } from "react";
import { isDialogOpen } from "@/lib/modal";

// Global Ctrl/Cmd shortcuts for settings, the browser, the API map, folders and sessions.
export function useAppHotkeys({
  blocked,
  canSwitch,
  hasWorkspace,
  toggleBrowser,
  toggleApiMap,
  toggleSettings,
  toggleFolderMenu,
  newSession,
}: {
  blocked: boolean;
  canSwitch: boolean;
  hasWorkspace: boolean;
  toggleBrowser: () => void;
  toggleApiMap: () => void;
  toggleSettings: () => void;
  toggleFolderMenu: () => void;
  newSession: () => void;
}) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      !(event.ctrlKey || event.metaKey) ||
      event.shiftKey ||
      event.altKey ||
      blocked ||
      isDialogOpen()
    )
      return;
    const key = event.key.toLowerCase();
    if (key === ",") {
      event.preventDefault();
      toggleSettings();
    } else if (key === "b") {
      event.preventDefault();
      if (!event.repeat) toggleBrowser();
    } else if (key === "g" && hasWorkspace) {
      event.preventDefault();
      if (!event.repeat) toggleApiMap();
    } else if (!canSwitch) {
      return;
    } else if (key === "o") {
      event.preventDefault();
      if (!event.repeat) toggleFolderMenu();
    } else if (key === "n" && hasWorkspace) {
      event.preventDefault();
      if (!event.repeat) newSession();
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
