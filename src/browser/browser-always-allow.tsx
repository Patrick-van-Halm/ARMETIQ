import { useSyncExternalStore } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { desktopPreferences } from "../settings/desktop-preferences";
import { BrowserHomePageSetting } from "./browser-home-page";

const key = "armetiq:browser-always-allow";
const changed = "armetiq:browser-always-allow-changed";
const read = () => desktopPreferences.read(key) === "true";
export const browserAlwaysAllowed = read;

function subscribe(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}

function write(enabled: boolean) {
  desktopPreferences.write(key, String(enabled));
  window.dispatchEvent(new Event(changed));
}

export function useBrowserAlwaysAllow() {
  return [useSyncExternalStore(subscribe, read), write] as const;
}

export function BrowserAlwaysAllowSetting() {
  const [enabled, setEnabled] = useBrowserAlwaysAllow();
  return (
    <section aria-labelledby="browser-permission-heading">
      <h2 id="browser-permission-heading" className="text-sm font-semibold">
        Browser
      </h2>
      <div className="mt-3 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <Label htmlFor="browser-always-allow">
            Always allow browser actions
          </Label>
          <p
            id="browser-always-allow-scope"
            className="mt-1 text-sm text-muted-foreground"
          >
            Let agents open, read, screenshot, click and type in the Browser tab
            without asking. Sign-ins, diagnostics, and device previews always
            ask. Turn this off to approve each action.
          </p>
        </div>
        <Switch
          id="browser-always-allow"
          aria-describedby="browser-always-allow-scope"
          checked={enabled}
          onCheckedChange={setEnabled}
        />
      </div>
      <BrowserHomePageSetting />
    </section>
  );
}
