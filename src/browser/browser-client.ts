import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type BrowserBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type BrowserState = {
  url: string;
  title: string;
  loading: boolean;
  error: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  navigationId: number | null;
  requestedUrl: string;
};

type BrowserPage = {
  url: string;
  title: string;
  html: string;
  truncated: boolean;
};

export const getBrowserStatus = () => invoke<BrowserState>("browser_status");

export const listenToBrowserState = (onState: (state: BrowserState) => void) =>
  listen<BrowserState>("browser-state", ({ payload }) => onState(payload));

export const navigateBrowser = (input: string, search = false) =>
  invoke<string>("browser_navigate", { input, search });

export const browserHistory = (action: "back" | "forward" | "reload") =>
  invoke<void>("browser_history", { action });

export const getBrowserPage = (navigationId?: number) =>
  invoke<BrowserPage>("browser_page", { navigationId });

export const getBrowserSearchResults = (navigationId: number) =>
  invoke<{ title: string; url: string; snippet: string }[]>(
    "browser_search_results",
    { navigationId },
  );

let layout = Promise.resolve();
let latestLayout = 0;

// Hide/show calls share a queue across mounts so the old pane can't cover the new layout.
export function setBrowserBounds(bounds: BrowserBounds | null) {
  const request = ++latestLayout;
  const next = layout.then(() => {
    if (request !== latestLayout) return undefined;
    return invoke<void>("browser_layout", { bounds });
  });
  layout = next.catch(() => undefined);
  return next;
}
