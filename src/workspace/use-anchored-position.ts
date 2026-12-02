import { type RefObject, useLayoutEffect } from "react";

const gap = 8;

export function useAnchoredPosition(
  menu: RefObject<HTMLElement | null>,
  anchor: HTMLElement,
) {
  useLayoutEffect(() => {
    const node = menu.current;
    if (!node) return;
    const place = () => {
      const own = anchor.getBoundingClientRect();
      // A centered button can lack room on its right; the sidebar always has it.
      const target =
        // aislop-ignore-next-line react/immutability -- positions the menu DOM node from layout measurements
        own.right + gap + node.offsetWidth + gap <= window.innerWidth
          ? own
          : (
              document.getElementById("workspace-button") ?? anchor
            ).getBoundingClientRect();
      const left = Math.min(
        target.right + gap,
        window.innerWidth - node.offsetWidth - gap,
      );
      const top = Math.min(
        target.top,
        window.innerHeight - node.offsetHeight - gap,
      );
      node.style.left = `${Math.max(gap, left)}px`;
      node.style.top = `${Math.max(gap, top)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [menu, anchor]);
}
