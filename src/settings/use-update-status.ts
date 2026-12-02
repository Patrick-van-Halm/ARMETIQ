import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";

type UpdatePhase =
  | "waiting"
  | "checking"
  | "updating"
  | "current"
  | "notInstalled"
  | "onDemand"
  | "failed";

export type UpdateComponent = {
  id: string;
  label: string;
  // Set for the ACP agents and the runtime they need, which install while the user waits.
  agent: string | null;
  version: string | null;
  phase: UpdatePhase;
  target: string | null;
  message: string | null;
};

export type UpdateStatus = {
  appVersion: string;
  components: UpdateComponent[];
  checking: boolean;
  checkedAt: number | null;
};

// The live status of the Pi engine, Node.js runtime, and ACP agent installs.
export function useUpdateStatus(active = true) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active) return;
    let current = true;
    let heard = false;
    // aislop-ignore-next-line react/set-state-in-effect -- clears the old failure when resubscribing to engine events
    setFailed(false);
    // Subscribe first so no change is missed between the read and the listener.
    const stop = listen<UpdateStatus>("updates-changed", ({ payload }) => {
      heard = true;
      if (current) setStatus(payload);
    });
    void stop.then(() =>
      invoke<UpdateStatus>("update_status").then(
        (result) => {
          if (current && !heard) setStatus(result);
        },
        () => {
          if (current) setFailed(true);
        },
      ),
    );
    return () => {
      current = false;
      void stop.then((unlisten) => unlisten());
    };
  }, [active]);
  return { status, failed };
}
