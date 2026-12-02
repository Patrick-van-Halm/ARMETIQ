import { useCallback, useState } from "react";

export function useFolderMenu() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // Outlives anchor so the menu can finish its closing animation.
  const [shown, setShown] = useState<HTMLElement | null>(null);
  if (anchor && anchor !== shown) setShown(anchor);
  const toggle = useCallback((next: HTMLElement) => {
    setAnchor((current) => (current === next ? null : next));
  }, []);
  const toggleFromShortcut = useCallback(() => {
    const sidebarButton = document.getElementById("workspace-button");
    setAnchor((current) => (current ? null : sidebarButton));
  }, []);
  const close = useCallback(() => setAnchor(null), []);
  const exited = useCallback(() => setShown(null), []);
  return { anchor, shown, toggle, toggleFromShortcut, close, exited };
}
