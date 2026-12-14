import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { errorText } from "../engine/pi-events";

export type WorktreePreview = {
  blockers: { checkout: string; id: string }[];
  discarded: string[];
  discardedCount: number;
  canReveal: boolean;
  base: string | null;
};

export function useWorktreeDestination(active: boolean) {
  const [destination, setDestination] = useState<string>();
  useEffect(() => {
    if (!active) return;
    let live = true;
    void invoke<string>("worktree_destination").then(
      (path) => {
        if (live) setDestination(path);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [active]);
  return destination;
}

export function WorktreeDetails({
  preview,
  root,
  pending,
  titleFor,
  closeSession,
}: {
  preview: WorktreePreview;
  root: string;
  pending: boolean;
  titleFor: (checkout: string, id: string) => string;
  closeSession?: (checkout: string, id: string) => Promise<void>;
}) {
  const [revealError, setRevealError] = useState<string>();
  async function reveal() {
    setRevealError(undefined);
    try {
      await invoke("reveal_worktree", { root });
    } catch (error) {
      setRevealError(errorText(error, "Could not reveal the worktree folder."));
    }
  }
  return (
    <div className="space-y-2 text-sm">
      {preview.base && (
        <p className="text-muted-foreground">
          Compare with Main: {preview.base}
        </p>
      )}
      {preview.canReveal && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => void reveal()}
        >
          Reveal folder
        </Button>
      )}
      {revealError && <InlineError message={revealError} />}
      {closeSession && preview.blockers.length > 0 && (
        <div className="space-y-1">
          <p>These open sessions block removal:</p>
          <ul className="divide-y divide-border">
            {preview.blockers.map(({ checkout, id }) => (
              <li
                key={id}
                className="flex items-center justify-between gap-2 py-1"
              >
                <span className="min-w-0 wrap-anywhere">
                  {titleFor(checkout, id)}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => void closeSession(checkout, id)}
                >
                  Close session
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {closeSession && preview.discardedCount > 0 && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            {preview.discardedCount}{" "}
            {preview.discardedCount === 1 ? "path" : "paths"} would be discarded
            by force delete
          </summary>
          <ul className="mt-1 max-h-36 overflow-auto font-mono text-xs">
            {[...new Set(preview.discarded)].map((path) => (
              <li className="wrap-anywhere" key={path}>
                {path}
              </li>
            ))}
          </ul>
          {preview.discardedCount > preview.discarded.length && (
            <p className="text-xs text-muted-foreground">
              Showing the first {preview.discarded.length}. Use Git status to
              see every path.
            </p>
          )}
        </details>
      )}
    </div>
  );
}
