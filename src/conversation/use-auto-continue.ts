import { useEffect, useRef } from "react";
import type { ChatQuota } from "../engine/chat-quota";
import { useAutoContinueSetting } from "../settings/auto-continue-setting";

const checkEveryMs = 15_000;

/** Continues once `resetAt` has passed while the saved preference is on. */
export function useAutoContinue(
  quota: ChatQuota | null,
  continueRun: (quota: ChatQuota, automatic: boolean) => Promise<boolean>,
) {
  const [enabled, setEnabled] = useAutoContinueSetting();
  // The caller's handler changes every render; keep the interval stable.
  const latest = useRef(continueRun);
  useEffect(() => {
    latest.current = continueRun;
  });
  useEffect(() => {
    if (!enabled || !quota?.auto || quota.resetsAt === null) return;
    const { resetsAt } = quota;
    // Polling the clock survives sleep, unlike one long timeout.
    let pending = false;
    const check = () => {
      if (pending || Date.now() < resetsAt) return;
      pending = true;
      void latest
        .current(quota, true)
        .then((sent) => {
          if (sent) window.clearInterval(timer);
        })
        .catch((error: unknown) =>
          console.error("Could not continue after quota reset", error),
        )
        .finally(() => {
          pending = false;
        });
    };
    const timer = window.setInterval(check, checkEveryMs);
    check();
    return () => window.clearInterval(timer);
  }, [enabled, quota]);

  return [enabled, setEnabled] as const;
}
