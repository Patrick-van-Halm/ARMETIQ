import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { useLastCompleteScan } from "../api-map/use-last-complete-scan";
import type { CodeRepoScan } from "./code-graph-model";

export function useCodeGraph(root: string) {
  const [lastComplete, rememberComplete] = useLastCompleteScan(root, "code");
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<{
    request: number;
    scans: CodeRepoScan[];
    error: string | null;
  }>({ request: -1, scans: [], error: null });

  useEffect(() => {
    let current = true;
    invoke<CodeRepoScan[]>("scan_code_graph").then(
      (scans) => {
        if (!current) return;
        setResult({ request, scans, error: null });
        if (scans.every(({ error, truncated }) => !error && !truncated))
          rememberComplete();
      },
      (error: unknown) => {
        if (current)
          setResult((previous) => ({
            ...previous,
            request,
            error: String(error),
          }));
      },
    );
    return () => {
      current = false;
    };
  }, [rememberComplete, request]);

  const refresh = useCallback(() => setRequest((value) => value + 1), []);
  return {
    scans: result.scans,
    lastComplete,
    error: result.request === request ? result.error : null,
    scanning: result.request !== request,
    refresh,
  };
}
