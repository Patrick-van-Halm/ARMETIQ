import { useSyncExternalStore } from "react";
import {
  desktopPreferences,
  subscribeDesktopPreferences,
} from "./desktop-preferences";

const autoContinueKey = "armetiq:auto-continue-after-limit";

export const autoContinueEnabled = () =>
  desktopPreferences.read(autoContinueKey) === "true";

function write(next: boolean) {
  desktopPreferences.write(autoContinueKey, String(next));
}

/** Saved choice to continue a chat automatically after a confirmed usage reset. */
export function useAutoContinueSetting() {
  return [
    useSyncExternalStore(subscribeDesktopPreferences, autoContinueEnabled),
    write,
  ] as const;
}
