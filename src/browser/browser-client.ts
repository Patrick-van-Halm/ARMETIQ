import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type BrowserBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type BrowserPreview = {
  tabId: number;
  viewport: { width: number; height: number; mobile: boolean } | undefined;
  userAgent: string | null;
};

type BrowserEmulation = Omit<BrowserPreview, "viewport"> & {
  viewport:
    | (NonNullable<BrowserPreview["viewport"]> & { scale: number })
    | null;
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
  target: string;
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

/** A profile targets that session’s agent tab, even while the session is parked. */
export const getBrowserStatus = (research = false, profile?: string) =>
  invoke<BrowserState>("browser_status", {
    research,
    agent: profile !== undefined,
    profile,
  });

export function listenToBrowserState(
  onState: (state: BrowserState) => void,
  research: boolean,
  profile?: string,
) {
  if (profile !== undefined) {
    return listen<{ profile: string; state: BrowserState }>(
      "browser-profile-state",
      ({ payload }) => {
        if (payload.profile === profile) onState(payload.state);
      },
    );
  }
  return listen<BrowserState>(
    research ? "research-browser-state" : "browser-state",
    ({ payload }) => onState(payload),
  );
}

export const navigateBrowser = (
  input: string,
  search = false,
  research = false,
  newTab = false,
  profile?: string,
) =>
  invoke<string>("browser_navigate", {
    input,
    search,
    research,
    newTab,
    agent: profile !== undefined,
    profile,
  });

export type BrowserTab = {
  id: number;
  title: string;
  url: string;
  loading: boolean;
  active: boolean;
  /** The tab the agent chose to work in. */
  agent: boolean;
  /** The agent opened this tab, so it may lock it. */
  own: boolean;
  locked: boolean;
};

export const listBrowserTabs = (profile?: string) =>
  invoke<BrowserTab[]>("browser_tabs", {
    agent: profile !== undefined,
    profile,
  });

/** Opens a blank tab, or shows or closes a tab; resolves to the tabs afterwards. */
export const changeBrowserTab = (
  action: "new" | "switch" | "close",
  id?: number,
  profile?: string,
) =>
  invoke<BrowserTab[]>("browser_tab", {
    action,
    id,
    agent: profile !== undefined,
    profile,
  });

export const setBrowserTabLock = (
  action: "lock" | "release" | "take_over" | "clear",
  owner?: string,
  profile?: string,
) => invoke<void>("browser_tab_lock", { action, owner, profile });

/** Reports the whole list when tabs open, close or switch, and single tabs as their pages change. */
export async function listenToBrowserTabs(
  onTabs: (tabs: BrowserTab[]) => void,
  onTab: (tab: BrowserTab) => void,
) {
  const unlisten = await Promise.all([
    listen<BrowserTab[]>("browser-tabs", ({ payload }) => onTabs(payload)),
    listen<BrowserTab>("browser-tab", ({ payload }) => onTab(payload)),
  ]);
  return () => {
    for (const stop of unlisten) stop();
  };
}

export const restoreBrowser = (key: string, fallback: string) =>
  invoke<void>("browser_restore", { key, fallback });

export const reopenBrowserTab = () => invoke<boolean>("browser_reopen");

export const listenToBrowserShortcuts = (
  onShortcut: (action: "find" | "reopen") => void,
) =>
  listen<"find" | "reopen">("browser-shortcut", ({ payload }) =>
    onShortcut(payload),
  );

export const findBrowserText = (
  tabId: number,
  action: "start" | "stop" | "next" | "previous",
  query?: string,
) => invoke<number | null>("browser_find", { tabId, action, query });

export const openInSystemBrowser = (url: string) =>
  invoke<void>("browser_open_external", { url });

export const browserHistory = (action: "back" | "forward" | "reload") =>
  invoke<void>("browser_history", { action });

export const openBrowserDevTools = () => invoke<void>("browser_devtools");

export type BrowserDiagnostic =
  | "console"
  | "network"
  | "memory"
  | "sources"
  | "performance";

export const readBrowserDiagnostics = (
  url: string,
  navigationId: number,
  kind: BrowserDiagnostic,
  profile: string,
) =>
  invoke<string>("browser_diagnostics", { url, navigationId, kind, profile });

export const getBrowserPage = (
  navigationId?: number,
  research = false,
  profile?: string,
) =>
  invoke<BrowserPage>("browser_page", {
    navigationId,
    research,
    agent: profile !== undefined,
    profile,
  });

/** The agent's tab is captured even when hidden; the browser paints it outside the window. */
export const captureBrowser = (research = false, profile?: string) =>
  invoke<BrowserCapture>("browser_capture", {
    research,
    agent: profile !== undefined,
    profile,
  });

export const inspectBrowser = (boxes: InspectBox[], target: string) =>
  invoke<(InspectedElement | null)[]>("browser_inspect", {
    boxes,
    target,
    research: false,
  });

export type BrowserInteraction = {
  action: "click" | "type" | "press" | "scroll" | "select" | "show";
  /** For show: the tab to bring into view. */
  tab?: number;
  target?: string;
  index?: number;
  pages?: number;
  x?: number;
  y?: number;
  text?: string;
};

export const setBrowserProfile = (key: string, runningProfiles: string[]) =>
  invoke<void>("browser_profile", { key, runningProfiles });

export const listBrowserElements = (profile: string) =>
  invoke<string>("browser_elements", { profile });

export const interactBrowser = (
  interaction: BrowserInteraction,
  profile: string,
) => invoke<string>("browser_interact", { interaction, profile });

export const getBrowserSearchResults = (navigationId: number) =>
  invoke<{ titleHtml: string; url: string; snippetHtml: string }[]>(
    "browser_search_results",
    { navigationId },
  );

let layout = Promise.resolve();
let latestLayout = 0;
let appliedEmulation: string | undefined;

// Hide/show calls share a queue across mounts so the old pane can't cover the new layout.
export function setBrowserBounds(
  bounds: BrowserBounds | null,
  research: boolean,
  emulation?: BrowserEmulation,
) {
  const request = ++latestLayout;
  const next = layout.then(async () => {
    if (request !== latestLayout) return;
    if (emulation) {
      const key = JSON.stringify(emulation);
      if (key !== appliedEmulation) {
        try {
          await invoke<void>("browser_emulate", emulation);
          appliedEmulation = key;
        } catch (error) {
          if (request === latestLayout) throw error;
          return;
        }
      }
    }
    if (request === latestLayout)
      await invoke<void>("browser_layout", { bounds, research });
  });
  layout = next.catch(() => undefined);
  return next;
}

export function emulateAgentBrowser(
  emulation: BrowserEmulation & {
    url: string;
    navigationId: number;
    profile: string;
  },
) {
  const next = layout.then(async () => {
    await invoke<void>("browser_emulate_agent", emulation);
    appliedEmulation = undefined;
  });
  layout = next.catch(() => undefined);
  return next;
}

export function captureApprovedBrowser(profile: string) {
  // Queued with layout changes, which would otherwise hide a tab painted for capture.
  const capture = layout.then(() => captureBrowser(false, profile));
  layout = capture.then(
    () => undefined,
    () => undefined,
  );
  return capture;
}
