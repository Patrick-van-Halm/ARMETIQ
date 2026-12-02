import { useEffect, useRef } from "react";
import { useAutoContinueSetting } from "../settings/auto-continue-setting";

// Claude rounds reset times to the minute, so wait a little past the shown time.
const resetGraceMs = 60_000;
const checkEveryMs = 15_000;

/** Continues once `resetAt` has passed while the saved preference is on. */
export function useAutoContinue(
  resetAt: number | null,
  continueRun: () => void,
) {
  const [enabled, setEnabled] = useAutoContinueSetting();
  // The caller's handler changes every render; keep the interval stable.
  const latest = useRef(continueRun);
  useEffect(() => {
    latest.current = continueRun;
  });
  useEffect(() => {
    if (!enabled || resetAt === null) return;
    // Polling the clock survives sleep, unlike one long timeout.
    const check = () => {
      if (Date.now() >= resetAt + resetGraceMs) latest.current();
    };
    check();
    const timer = window.setInterval(check, checkEveryMs);
    return () => window.clearInterval(timer);
  }, [enabled, resetAt]);

  return [enabled, setEnabled] as const;
}
