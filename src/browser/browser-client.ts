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

export type BrowserCapture = {
  image: string;
  width: number;
  height: number;
  url: string;
  title: string;
};

export type InspectBox = BrowserBounds;

export type InspectedElement = {
  selector: string;
  tag: string;
  text: string;
  html: string;
  styles: Record<string, string>;
  rect: InspectBox;
};

export const getBrowserStatus = (research = false) =>
  invoke<BrowserState>("browser_status", { research });

export const listenToBrowserState = (
  onState: (state: BrowserState) => void,
  research: boolean,
) =>
  listen<BrowserState>(
    research ? "research-browser-state" : "browser-state",
    ({ payload }) => onState(payload),
  );

export const navigateBrowser = (
  input: string,
  search = false,
  research = false,
) => invoke<string>("browser_navigate", { input, search, research });

export const browserHistory = (action: "back" | "forward" | "reload") =>
  invoke<void>("browser_history", { action });

export const getBrowserPage = (navigationId?: number, research = false) =>
  invoke<BrowserPage>("browser_page", { navigationId, research });

export const captureBrowser = (research = false) =>
  invoke<BrowserCapture>("browser_capture", { research });

export const inspectBrowser = (boxes: InspectBox[], research = false) =>
  invoke<(InspectedElement | null)[]>("browser_inspect", { boxes, research });

export const getBrowserSearchResults = (navigationId: number) =>
  invoke<{ titleHtml: string; url: string; snippetHtml: string }[]>(
    "browser_search_results",
    { navigationId },
  );

let layout = Promise.resolve();
let latestLayout = 0;

// Hide/show calls share a queue across mounts so the old pane can't cover the new layout.
export function setBrowserBounds(
  bounds: BrowserBounds | null,
  research: boolean,
) {
  const request = ++latestLayout;
  const next = layout.then(() => {
    if (request !== latestLayout) return undefined;
    return invoke<void>("browser_layout", { bounds, research });
  });
  layout = next.catch(() => undefined);
  return next;
}
