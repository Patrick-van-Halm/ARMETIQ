import { invoke } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

type Preview = {
  text: string | null;
  size: number;
  truncated: boolean;
  editable: boolean;
  media?: string;
};
type Loaded = { preview?: Preview; error?: string };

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
        if (sequence.current.value === request) setLoaded({ preview });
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

  const checkActive = useEffectEvent(() => {
    if (loaded?.preview?.editable && document.visibilityState === "visible")
      reload();
  });
  useEffect(() => {
    const timer = window.setInterval(() => checkActive(), 4000);
    const focus = () => checkActive();
    window.addEventListener("focus", focus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, []);

  return {
    ...loaded,
    reload,
    saved(text: string) {
      sequence.current.value++;
      setLoaded((current) =>
        current?.preview ? { preview: { ...current.preview, text } } : current,
      );
    },
  };
}
