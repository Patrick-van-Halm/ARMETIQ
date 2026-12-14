import { type PointerEvent, useRef, useState } from "react";
import { dragMention, dropMention, mentionToken } from "./mention-drag";

type DragRow = { path: string; name: string; dir: boolean };
type Ghost = { label: string; x: number; y: number };

/** Pointer drag from a row to the composer; returns the ghost to draw. */
export function useRowDrag() {
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const start = useRef<{ x: number; y: number; row: DragRow } | null>(null);
  const dragged = useRef(false);

  const onPointerDown =
    (row: DragRow) => (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      start.current = { x: event.clientX, y: event.clientY, row };
      dragged.current = false;
      event.currentTarget.setPointerCapture(event.pointerId);
    };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const from = start.current;
    if (!from) return;
    const at = { x: event.clientX, y: event.clientY };
    if (!dragged.current && Math.hypot(at.x - from.x, at.y - from.y) < 5)
      return;
    dragged.current = true;
    setGhost({ label: from.row.name, ...at });
    dragMention(at);
  };
  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    const from = start.current;
    start.current = null;
    if (!from || !dragged.current) return;
    setGhost(null);
    dragMention(null);
    dropMention([mentionToken(from.row.path, from.row.dir)], {
      x: event.clientX,
      y: event.clientY,
    });
  };
  const onPointerCancel = () => {
    start.current = null;
    setGhost(null);
    dragMention(null);
  };
  /** True once for the click that ends a drag, so it does not open the row. */
  const consumeDrag = () => {
    const was = dragged.current;
    dragged.current = false;
    return was;
  };
  return {
    ghost,
    consumeDrag,
    handlers: (row: DragRow) => ({
      onPointerDown: onPointerDown(row),
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    }),
  };
}
