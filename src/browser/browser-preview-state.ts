import { emulateAgentBrowser } from "./browser-client";
import type {
  UserAgentPreset,
  ViewportPreset,
} from "./browser-emulation-presets";

export const defaultPreview = { viewportId: "", userAgentId: "" };

type Selection = typeof defaultPreview & { customViewport?: ViewportPreset };
const previews = new Map<number, Selection>();
const changed = "armetiq:browser-preview-changed";

export const subscribeBrowserPreview = (onChange: () => void) => {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
};

export const getBrowserPreview = (tabId: number | undefined): Selection =>
  (tabId === undefined ? undefined : previews.get(tabId)) ?? defaultPreview;

export function setBrowserPreview(tabId: number, preview: Selection) {
  if (preview.viewportId || preview.userAgentId) previews.set(tabId, preview);
  else previews.delete(tabId);
  window.dispatchEvent(new Event(changed));
}

export async function applyAgentBrowserPreview({
  profile,
  tabId,
  url,
  navigationId,
  viewport,
  userAgent,
}: {
  profile: string;
  tabId: number;
  url: string;
  navigationId: number;
  viewport: ViewportPreset | null;
  userAgent: UserAgentPreset | null;
}) {
  await emulateAgentBrowser({
    profile,
    tabId,
    url,
    navigationId,
    viewport: viewport && {
      width: viewport.width,
      height: viewport.height,
      mobile: viewport.mobile,
      scale: 1,
    },
    userAgent: userAgent?.userAgent ?? null,
  });
  setBrowserPreview(tabId, {
    viewportId: viewport?.id ?? "",
    userAgentId: userAgent?.id ?? "",
    ...(viewport?.id === "agent-custom" ? { customViewport: viewport } : {}),
  });
}
