import { useCallback, useState } from "react";
import { desktopPreferences } from "@/settings/desktop-preferences";

export function useLastCompleteScan(root: string, source: "api" | "code") {
  const key = `armetiq:graph-scan:${source}:${root}`;
  const [lastComplete, setLastComplete] = useState<number | null>(() => {
    const value = Number(desktopPreferences.read(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  });
  const rememberComplete = useCallback(() => {
    const now = Date.now();
    setLastComplete(now);
    desktopPreferences.write(key, String(now));
  }, [key]);
  return [lastComplete, rememberComplete] as const;
}
