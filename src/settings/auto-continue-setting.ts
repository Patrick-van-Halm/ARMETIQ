import { useSyncExternalStore } from "react";
import {
  desktopPreferences,
  subscribeDesktopPreferences,
} from "./desktop-preferences";

const autoContinueKey = "armetiq:auto-continue-after-limit";

const read = () => desktopPreferences.read(autoContinueKey) === "true";

function write(next: boolean) {
  desktopPreferences.write(autoContinueKey, String(next));
}

/** Saved choice to continue Claude automatically after a usage limit resets. */
export function useAutoContinueSetting() {
  return [
    useSyncExternalStore(subscribeDesktopPreferences, read),
    write,
  ] as const;
}
