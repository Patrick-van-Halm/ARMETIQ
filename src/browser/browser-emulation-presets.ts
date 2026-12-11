import { useMemo, useSyncExternalStore } from "react";
import { desktopPreferences } from "../settings/desktop-preferences";

export type ViewportPreset = {
  id: string;
  name: string;
  width: number;
  height: number;
  mobile: boolean;
};

export type UserAgentPreset = {
  id: string;
  name: string;
  userAgent: string;
};

type Preset = ViewportPreset | UserAgentPreset;

export const minViewportSize = 200;
export const maxViewportSize = 7680;
export const maxUserAgentLength = 512;

const viewports: readonly ViewportPreset[] = [
  { id: "iphone", name: "iPhone 15", width: 393, height: 852, mobile: true },
  { id: "pixel", name: "Pixel 8", width: 412, height: 915, mobile: true },
  { id: "ipad", name: "iPad Air", width: 820, height: 1180, mobile: true },
  { id: "desktop", name: "Desktop", width: 1440, height: 900, mobile: false },
];

const userAgents: readonly UserAgentPreset[] = [
  {
    id: "iphone",
    name: "iPhone Safari",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  },
  {
    id: "pixel",
    name: "Android Chrome",
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Mobile Safari/537.36",
  },
  {
    id: "ipad",
    name: "iPad Safari",
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  },
];

const key = "armetiq:browser-emulation-presets";
const changed = "armetiq:browser-emulation-presets-changed";

export function isViewportSize(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= minViewportSize &&
    value <= maxViewportSize
  );
}

export function isPresetUserAgent(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxUserAgentLength &&
    !/[^ -~]/.test(value)
  );
}

function isCustomPreset(value: unknown): value is Preset {
  if (
    !value ||
    typeof value !== "object" ||
    !("id" in value) ||
    typeof value.id !== "string" ||
    !value.id.startsWith("custom-") ||
    !("name" in value) ||
    typeof value.name !== "string" ||
    !value.name.trim()
  ) {
    return false;
  }
  return "width" in value
    ? isViewportSize(value.width) &&
        "height" in value &&
        isViewportSize(value.height) &&
        "mobile" in value &&
        typeof value.mobile === "boolean"
    : "userAgent" in value && isPresetUserAgent(value.userAgent);
}

function parseCustomPresets(raw: string | undefined): readonly Preset[] {
  try {
    const saved: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(saved) ? saved.filter(isCustomPreset) : [];
  } catch {
    return [];
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}

const read = () => desktopPreferences.read(key);

function write(presets: readonly Preset[]) {
  desktopPreferences.write(key, JSON.stringify(presets));
  window.dispatchEvent(new Event(changed));
}

export function saveBrowserEmulationPreset(preset: Preset) {
  const saved = parseCustomPresets(read());
  write(
    saved.some(({ id }) => id === preset.id)
      ? saved.map((item) => (item.id === preset.id ? preset : item))
      : [...saved, preset],
  );
}

export function removeBrowserEmulationPreset(id: string) {
  write(parseCustomPresets(read()).filter((item) => item.id !== id));
}

export function useCustomBrowserEmulationPresets() {
  const raw = useSyncExternalStore(subscribe, read);
  return useMemo(() => parseCustomPresets(raw), [raw]);
}

export function useBrowserEmulationPresets(): {
  viewports: readonly ViewportPreset[];
  userAgents: readonly UserAgentPreset[];
} {
  const custom = useCustomBrowserEmulationPresets();
  return useMemo(
    () => ({
      viewports: [...viewports, ...custom.filter((item) => "width" in item)],
      userAgents: [
        ...userAgents,
        ...custom.filter((item) => "userAgent" in item),
      ],
    }),
    [custom],
  );
}
