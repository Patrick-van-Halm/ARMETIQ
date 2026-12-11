import { type RefObject, useLayoutEffect } from "react";
import { type BrowserPreview, setBrowserBounds } from "./browser-client";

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
  preview?: BrowserPreview,
) {
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;

    let active = true;
    let previous: string | undefined;
    const update = () => {
      const rect = element.getBoundingClientRect();
      const device = preview?.viewport;
      const scale = device
        ? Math.max(
            0.001,
            Math.min(
              1,
              Math.max(1, rect.width - 16) / device.width,
              Math.max(1, rect.height - 16) / device.height,
            ),
          )
        : 1;
      const width = device ? device.width * scale : rect.width;
      const height = device ? device.height * scale : rect.height;
      const bounds =
        visible &&
        !hasBrowserOverlay() &&
        rect.width >= width &&
        rect.height >= height &&
        width >= 1 &&
        height >= 1
          ? {
              x: rect.left + (rect.width - width) / 2,
              y: rect.top + (rect.height - height) / 2,
              width,
              height,
            }
          : null;
      const emulation = preview && {
        tabId: preview.tabId,
        viewport: device
          ? {
              width: device.width,
              height: device.height,
              mobile: device.mobile,
              scale,
            }
          : null,
        userAgent: preview.userAgent,
      };
      const key = JSON.stringify([bounds, emulation]);
      if (key === previous) return;
      previous = key;
      void setBrowserBounds(bounds, research, emulation).catch(
        (error: unknown) => {
          if (active)
            onError(
              preview && typeof error === "string"
                ? error
                : "Could not position the browser.",
            );
        },
      );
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
  }, [onError, preview, research, viewport, visible]);
}
