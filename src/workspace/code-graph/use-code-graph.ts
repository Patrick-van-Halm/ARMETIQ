import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import type { CodeRepoScan } from "./code-graph-model";

export function useCodeGraph() {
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
        if (current) setResult({ request, scans, error: null });
      },
      (error: unknown) => {
        if (current) setResult({ request, scans: [], error: String(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [request]);

  const refresh = useCallback(() => setRequest((value) => value + 1), []);
  return {
    scans: result.scans,
    error: result.request === request ? result.error : null,
    scanning: result.request !== request,
    refresh,
  };
}
