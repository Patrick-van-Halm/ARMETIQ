import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildContracts,
  mergeScans,
  type Repo,
  type RepoScan,
} from "./api-map-model";
import { useLastCompleteScan } from "./use-last-complete-scan";

type WatchStatus = { id: number; watched: number; unwatched: string[] };

/** How the map stays current: file events, a timer, or both. */
export type Freshness =
  | { mode: "starting" }
  | { mode: "watching" }
  | { mode: "polling"; reason: string };

const POLL_MS = 4000;
// File events can be dropped, for example when a watched folder is replaced; rescan rarely anyway.
const SAFETY_MS = 60_000;

/** Starts the native file watch; returns a function that stops it. */
function watchFiles(
  onChange: () => void,
  onFreshness: (freshness: Freshness) => void,
) {
  let watchId: number | null = null;
  const unlisten = listen<number>("api-map-changed", ({ payload }) => {
    if (payload === watchId) onChange();
  });
  const watch = unlisten
    .then(() => invoke<WatchStatus>("watch_api_map"))
    .then(({ id, unwatched }) => {
      watchId = id;
      const remote = `${unwatched.join(", ")} ${unwatched.length === 1 ? "is" : "are"} on WSL or SSH, so ARMETIQ checks every few seconds.`;
      onFreshness(
        unwatched.length
          ? { mode: "polling", reason: remote }
          : { mode: "watching" },
      );
    })
    .catch((cause: unknown) =>
      onFreshness({
        mode: "polling",
        reason: `${String(cause)} ARMETIQ checks every few seconds instead.`,
      }),
    );
  return () => {
    void unlisten.then((stop) => stop()).catch(() => undefined);
    void watch.then(() => {
      if (watchId !== null)
        invoke("unwatch_api_map", { id: watchId }).catch(() => undefined);
    });
  };
}

/** Scans the open workspace while mounted, rescanning when its files change. */
export function useApiMap(root: string) {
  const [lastComplete, rememberComplete] = useLastCompleteScan(root, "api");
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [freshness, setFreshness] = useState<Freshness>({ mode: "starting" });
  const rescan = useRef<() => void>(null);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let interval = POLL_MS;
    let running = false;
    let pending = false;
    let last = "";

    const schedule = () => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(() => void scan(), interval);
    };
    const scan = async () => {
      if (stopped) return;
      if (running || document.hidden) {
        pending = true;
        return;
      }
      running = true;
      pending = false;
      setScanning(true);
      try {
        const scans = await invoke<RepoScan[]>("scan_api_map");
        const snapshot = JSON.stringify(scans);
        if (!stopped && snapshot !== last) {
          last = snapshot;
          setRepos((previous) => mergeScans(previous ?? [], scans));
        }
        if (!stopped) {
          setError(null);
          if (scans.every(({ error, truncated }) => !error && !truncated))
            rememberComplete();
        }
      } catch (cause) {
        if (!stopped) setError(String(cause));
      } finally {
        running = false;
        if (!stopped) setScanning(false);
      }
      if (pending) void scan();
      else schedule();
    };
    const onVisible = () => {
      if (!document.hidden && pending) void scan();
    };
    document.addEventListener("visibilitychange", onVisible);

    const stopWatching = watchFiles(
      () => void scan(),
      (next) => {
        if (stopped) return;
        setFreshness(next);
        if (next.mode === "watching") {
          interval = SAFETY_MS;
          schedule();
        }
      },
    );
    rescan.current = () => void scan();
    void scan();

    return () => {
      rescan.current = null;
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      stopWatching();
    };
  }, [rememberComplete]);

  const contracts = useMemo(() => buildContracts(repos ?? []), [repos]);
  return {
    repos,
    contracts,
    error,
    lastComplete,
    scanning,
    freshness,
    refresh: () => rescan.current?.(),
  };
}
