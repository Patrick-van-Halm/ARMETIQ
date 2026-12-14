import { type PointerEvent, useEffect, useRef, useState } from "react";
import { dragMention, dropMention, mentionToken } from "../files/mention-drag";
import type { CodeNode, CodeRepoScan } from "./code-graph-model";

type Ghost = { label: string; x: number; y: number };

const normalize = (path: string) =>
  path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** The `@path` mention for a file or folder card, when it lies inside the open workspace. */
export function graphMentionToken(
  { id, kind }: Pick<CodeNode, "id" | "kind">,
  scans: CodeRepoScan[],
  workspaceRoot: string,
) {
  if (kind !== "file" && kind !== "folder") return undefined;
  const match = /^(\d+):(.+)$/s.exec(id);
  const scan = match && scans[Number(match[1])];
  if (!match?.[2] || !scan) return undefined;
  const root = normalize(workspaceRoot);
  const repo = normalize(scan.path);
  if (repo !== root && !repo.startsWith(`${root}/`)) return undefined;
  // Keep the repository's own casing for the part below the workspace root.
  const prefix = scan.path
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .slice(root.length + 1);
  return mentionToken(
    prefix ? `${prefix}/${match[2]}` : match[2],
    kind === "folder",
  );
}

/** Drags a card into the prompt to mention it; returns the label to draw under the pointer. */
export function useGraphMentionDrag() {
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), []);

  function start(event: PointerEvent, token: string, label: string) {
    if (event.button !== 0) return;
    stop.current?.();
    const from = { x: event.clientX, y: event.clientY };
    let dragging = false;
    const move = ({ clientX: x, clientY: y }: globalThis.PointerEvent) => {
      if (!dragging && Math.hypot(x - from.x, y - from.y) < 5) return;
      dragging = true;
      setGhost({ label, x, y });
      dragMention({ x, y });
    };
    const finish = (drop: boolean) => (end: globalThis.PointerEvent) => {
      stop.current?.();
      if (!dragging) return;
      dragMention(null);
      if (drop) dropMention([token], { x: end.clientX, y: end.clientY });
    };
    const up = finish(true);
    const cancel = finish(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    stop.current = () => {
      stop.current = undefined;
      setGhost(null);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }

  const element = ghost && (
    <span
      aria-hidden="true"
      className="pointer-events-none fixed z-50 flex items-center gap-1 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-lg"
      style={{ left: ghost.x + 12, top: ghost.y + 8 }}
    >
      @{ghost.label}
    </span>
  );
  return { ghost: element, start };
}
