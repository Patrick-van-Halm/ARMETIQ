import { invoke } from "@tauri-apps/api/core";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/ui/toast";
import {
  observeReferenceStamps,
  type ReferenceWarning,
} from "./reference-stamp-status";

const noWarnings = new Map<string, ReferenceWarning>();

export function useReferenceStamps(
  workspaceRoot: string | undefined,
  paths: string[],
  editor: RefObject<HTMLDivElement | null>,
) {
  const pathKey = [
    ...new Set(paths.filter((path) => path && !path.includes("\0"))),
  ]
    .sort()
    .join("\0");
  const toast = useToast();
  const baseline = useRef<{ root: string; stamps: Map<string, string> }>(
    undefined,
  );
  const mounted = useRef(false);
  const [result, setResult] = useState<{
    root: string;
    key: string;
    warnings: Map<string, ReferenceWarning>;
  }>();
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!workspaceRoot || !pathKey) {
      baseline.current = undefined;
      return;
    }
    const files = pathKey.split("\0");
    const previous = baseline.current;
    const stamps = new Map(
      previous?.root === workspaceRoot
        ? files.flatMap((file) => {
            const stamp = previous.stamps.get(file);
            return stamp === undefined ? [] : [[file, stamp]];
          })
        : [],
    );
    baseline.current = { root: workspaceRoot, stamps };
    let active = true;
    let latest = 0;

    function check(beforeSend = false) {
      const sequence = ++latest;
      void invoke<unknown>("workspace_reference_stamps", {
        workspaceRoot,
        paths: files,
      }).then(
        (values) => {
          if ((!active && !beforeSend) || !Array.isArray(values)) return;
          const warnings = observeReferenceStamps(
            files,
            values,
            active ? stamps : new Map(stamps),
          );
          if (active && sequence === latest && workspaceRoot)
            setResult({ root: workspaceRoot, key: pathKey, warnings });
          if (beforeSend && mounted.current && warnings.size) {
            const details = files
              .filter((file) => warnings.has(file))
              .slice(0, 3)
              .map(
                (file) =>
                  `${file}: ${warnings.get(file) === "changed" ? "changed since attaching" : "missing or unavailable"}`,
              );
            toast.show({
              id: "stale-file-references",
              tone: "info",
              message: `Referenced files to review: ${details.join("; ")}`,
            });
          }
        },
        () => {
          // A failed native lookup must not interrupt typing or sending.
        },
      );
    }

    const form = editor.current?.closest("form");
    const onFocus = () => check();
    const beforeSend = () => check(true);
    const timer = window.setTimeout(onFocus, 180);
    window.addEventListener("focus", onFocus);
    form?.addEventListener("submit", beforeSend);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      form?.removeEventListener("submit", beforeSend);
    };
  }, [editor, pathKey, toast, workspaceRoot]);

  return result && result.root === workspaceRoot && result.key === pathKey
    ? result.warnings
    : noWarnings;
}
