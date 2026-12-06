import { useSyncExternalStore } from "react";
import { desktopPreferences } from "./desktop-preferences";

const autoContinueKey = "armetiq:auto-continue-after-limit";
const changed = "armetiq:auto-continue-after-limit-changed";

const read = () => desktopPreferences.read(autoContinueKey) === "true";

function subscribe(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}

function write(next: boolean) {
  desktopPreferences.write(autoContinueKey, String(next));
  window.dispatchEvent(new Event(changed));
}

/** Saved choice to continue Claude automatically after a usage limit resets. */
export function useAutoContinueSetting() {
  return [useSyncExternalStore(subscribe, read), write] as const;
}
