import { useEffect, useState } from "react";
import {
  type BrowserState,
  getBrowserStatus,
  listenToBrowserState,
} from "./browser-client";

export function useBrowserState(
  enabled = true,
  research = false,
  agent = false,
) {
  const [state, setState] = useState<BrowserState>();
  const [unavailable, setUnavailable] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let heard = false;
    const subscription = listenToBrowserState(
      (next) => {
        heard = true;
        if (active) {
          setState(next);
          setUnavailable("");
        }
      },
      research,
      agent,
    );
    void subscription
      .then(async () => {
        if (!active) return;
        const initial = await getBrowserStatus(research, agent);
        if (active && !heard) setState(initial);
      })
      .catch((error: unknown) => {
        if (active && !heard) {
          setUnavailable(
            typeof error === "string" ? error : "Browser unavailable.",
          );
        }
      });
    return () => {
      active = false;
      void subscription.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [enabled, research, agent]);
  return { state, unavailable };
}
