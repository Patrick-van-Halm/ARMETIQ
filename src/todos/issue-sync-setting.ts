import { useSyncExternalStore } from "react";
import { desktopPreferences } from "../settings/desktop-preferences";

const key = "armetiq:auto-sync-issues";
const changed = "armetiq:auto-sync-issues-changed";
const read = () => desktopPreferences.read(key) === "true";

function subscribe(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}

function write(enabled: boolean) {
  desktopPreferences.write(key, String(enabled));
  window.dispatchEvent(new Event(changed));
}

export function useIssueSyncSetting() {
  return [useSyncExternalStore(subscribe, read), write] as const;
}
