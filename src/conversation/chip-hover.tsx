import { cn } from "cn";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { hoverCardSurface } from "../components/ui/hover-card";

/** Card width plus margin, to keep the card inside the window. */
const CARD_SPACE = 328;

/** Hover card for the composer's mention chips, which the editor builds outside React. */
export function useChipHover() {
  const timer = useRef<number | undefined>(undefined);
  const [card, setCard] = useState<{
    text: string;
    left: number;
    bottom: number;
  } | null>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const hide = () => {
    window.clearTimeout(timer.current);
    setCard(null);
  };
  const onPointerOver = (event: PointerEvent<HTMLElement>) => {
    const chip =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-token]")
        : null;
    const text = chip?.getAttribute("aria-label");
    window.clearTimeout(timer.current);
    if (!chip || !text) return setCard(null);
    timer.current = window.setTimeout(() => {
      if (!chip.isConnected) return;
      const rect = chip.getBoundingClientRect();
      setCard({
        text,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - CARD_SPACE)),
        bottom: window.innerHeight - rect.top + 4,
      });
    }, 300);
  };
  const element =
    card &&
    createPortal(
      // The chip's aria-label already names it for assistive technology.
      <div
        aria-hidden="true"
        className={cn(
          hoverCardSurface,
          "pointer-events-none fixed z-50 animate-in fade-in-0 zoom-in-95 motion-reduce:animate-none",
        )}
        style={{ left: card.left, bottom: card.bottom }}
      >
        {card.text}
      </div>,
      document.body,
    );
  return { onPointerOver, onPointerLeave: hide, hide, element };
}
