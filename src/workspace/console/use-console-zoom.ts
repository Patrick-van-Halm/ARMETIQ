import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { desktopPreferences } from "../../settings/desktop-preferences";

const ZOOM_KEY = "armetiq:console-zoom";
const DEFAULT_FONT_SIZE = 13;
const MIN_FONT_SIZE = 9;
const MAX_FONT_SIZE = 28;
type FontSizes = Record<string, number>;

function readFontSizes(): FontSizes {
  try {
    const stored: unknown = JSON.parse(
      desktopPreferences.read(ZOOM_KEY) ?? "null",
    );
    if (
      stored === null ||
      typeof stored !== "object" ||
      Array.isArray(stored)
    ) {
      return {};
    }
    const entries: [string, unknown][] = Object.entries(stored);
    const sizes: FontSizes = {};
    for (const [target, size] of entries) {
      if (
        typeof size === "number" &&
        Number.isInteger(size) &&
        size >= MIN_FONT_SIZE &&
        size <= MAX_FONT_SIZE &&
        (target.startsWith("shell:") || target.startsWith("task:"))
      ) {
        sizes[target] = size;
      }
    }
    return sizes;
  } catch {
    return {};
  }
}

function changeFontSize(sizes: FontSizes, target: string, steps?: number) {
  const size = sizes[target] ?? DEFAULT_FONT_SIZE;
  const next =
    steps === undefined
      ? DEFAULT_FONT_SIZE
      : Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size + steps));
  return next === size ? sizes : { ...sizes, [target]: next };
}

export function useConsoleZoom(target: string | undefined) {
  const pane = useRef<HTMLElement>(null);
  const [sizes, setSizes] = useState(readFontSizes);

  useEffect(() => {
    try {
      desktopPreferences.write(ZOOM_KEY, JSON.stringify(sizes));
    } catch {
      // Zoom still works for the current app instance without storage.
    }
  }, [sizes]);

  function fontSizeFor(key: string) {
    return sizes[key] ?? DEFAULT_FONT_SIZE;
  }

  function resetZoom() {
    if (target) setSizes((current) => changeFontSize(current, target));
  }

  function onZoomKey(event: KeyboardEvent<HTMLElement>) {
    if (
      !target ||
      !event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    )
      return;
    const { key } = event;
    if (key !== "+" && key !== "=" && key !== "-" && key !== "0") return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "0") resetZoom();
    else
      setSizes((current) =>
        changeFontSize(current, target, key === "-" ? -1 : 1),
      );
  }

  useEffect(() => {
    const node = pane.current;
    if (!node || !target) return;
    let pending = 0;
    let lastWheel = 0;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      const units = event.deltaMode;
      if (!event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      const delta = event.deltaY * (units === 1 ? 16 : units === 2 ? 100 : 1);
      if (
        event.timeStamp - lastWheel > 200 ||
        Math.sign(pending) !== Math.sign(delta)
      )
        pending = 0;
      lastWheel = event.timeStamp;
      pending += delta;
      const steps = Math.trunc(pending / 100);
      pending -= steps * 100;
      if (steps) setSizes((current) => changeFontSize(current, target, -steps));
    };
    node.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => node.removeEventListener("wheel", onWheel, true);
  }, [target]);

  const fontSize = target ? fontSizeFor(target) : DEFAULT_FONT_SIZE;
  return {
    pane,
    fontSizeFor,
    zoomPercent: Math.round((fontSize / DEFAULT_FONT_SIZE) * 100),
    onZoomKey,
    resetZoom,
  };
}
