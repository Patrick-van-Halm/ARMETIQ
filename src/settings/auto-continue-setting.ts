import { useSyncExternalStore } from "react";

const autoContinueKey = "armetiq:auto-continue-after-limit";
const changed = "armetiq:auto-continue-after-limit-changed";

const read = () => localStorage.getItem(autoContinueKey) === "true";

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === autoContinueKey) onChange();
  };
  window.addEventListener(changed, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(changed, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function write(next: boolean) {
  localStorage.setItem(autoContinueKey, String(next));
  window.dispatchEvent(new Event(changed));
}

/** Saved choice to continue Claude automatically after a usage limit resets. */
export function useAutoContinueSetting() {
  return [useSyncExternalStore(subscribe, read), write] as const;
}
