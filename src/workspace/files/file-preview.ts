import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";

type Preview = {
  text: string | null;
  size: number;
  truncated: boolean;
  editable: boolean;
  media?: string;
  revision?: string;
};
type Loaded = { preview?: Preview; error?: string; diskChanges?: number };

function contentChanged(previous: Preview, next: Preview) {
  return (
    previous.text !== next.text ||
    previous.revision !== next.revision ||
    ((previous.revision !== undefined || next.revision !== undefined) &&
      previous.size !== next.size)
  );
}

export function useFilePreview(
  workspaceRoot: string,
  path: string,
  refresh: number,
) {
  const [loaded, setLoaded] = useState<Loaded>();
  const sequence = useRef({ value: 0 });

  const reload = useCallback(() => {
    const request = ++sequence.current.value;
    void invoke<Preview>("read_workspace_file", { workspaceRoot, path }).then(
      (preview) => {
        if (sequence.current.value !== request) return;
        setLoaded((previous) => ({
          preview,
          diskChanges:
            (previous?.diskChanges ?? 0) +
            (previous?.preview && contentChanged(previous.preview, preview)
              ? 1
              : 0),
        }));
      },
      (error: unknown) => {
        if (sequence.current.value === request)
          setLoaded((previous) => ({ ...previous, error: String(error) }));
      },
    );
  }, [workspaceRoot, path]);

  // Refresh counters are also bumped after tool writes and filesystem changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh intentionally re-reads this file.
  useEffect(() => {
    const counter = sequence.current;
    reload();
    return () => {
      counter.value++;
    };
  }, [reload, refresh]);

  useEffect(() => {
    const checkActive = () => {
      if (document.visibilityState === "visible") reload();
    };
    const timer = window.setInterval(checkActive, 4000);
    window.addEventListener("focus", checkActive);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", checkActive);
    };
  }, [reload]);

  return {
    ...loaded,
    reload,
    saved(text: string) {
      sequence.current.value++;
      setLoaded((current) =>
        current?.preview
          ? {
              diskChanges: current.diskChanges ?? 0,
              preview: { ...current.preview, text },
            }
          : current,
      );
    },
  };
}
