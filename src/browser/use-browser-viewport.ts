import { type RefObject, useLayoutEffect } from "react";
import { setBrowserBounds } from "./browser-client";

export function hasBrowserOverlay() {
  return Boolean(
    document.querySelector(
      '[data-slot="dialog-overlay"], [role="dialog"][aria-modal="true"], [role="alertdialog"]',
    ),
  );
}

export function useBrowserViewport(
  viewport: RefObject<HTMLDivElement | null>,
  visible: boolean,
  onError: (error: string) => void,
  research = false,
) {
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;

    let active = true;
    let previous: string | undefined;
    const update = () => {
      const rect =
        visible && !hasBrowserOverlay()
          ? element.getBoundingClientRect()
          : null;
      const bounds =
        rect && rect.width >= 1 && rect.height >= 1
          ? {
              x: rect.left,
              y: rect.top,
              width: rect.width,
              height: rect.height,
            }
          : null;
      const key = JSON.stringify(bounds);
      if (key === previous) return;
      previous = key;
      void setBrowserBounds(bounds, research).catch(() => {
        if (active) onError("Could not position the browser.");
      });
    };

    update();
    if (!visible)
      return () => {
        active = false;
      };

    const resize = new ResizeObserver(update);
    resize.observe(element);
    // Radix portals mount outside the pane and do not resize it.
    const mutations = new MutationObserver(update);
    mutations.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-modal", "role", "class", "style"],
    });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);

    return () => {
      active = false;
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      void setBrowserBounds(null, research).catch((error: unknown) => {
        console.error("Could not hide the browser:", error);
      });
    };
  }, [onError, research, viewport, visible]);
}
