import { useMemo, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { useBrowserEmulationPresets } from "./browser-emulation-presets";
import {
  type defaultPreview,
  getBrowserPreview,
  setBrowserPreview,
  subscribeBrowserPreview,
} from "./browser-preview-state";

const native = "";

export function useBrowserEmulation(tabId: number | undefined) {
  const presets = useBrowserEmulationPresets();
  const selected = useSyncExternalStore(subscribeBrowserPreview, () =>
    getBrowserPreview(tabId),
  );
  const viewports = selected.customViewport
    ? [...presets.viewports, selected.customViewport]
    : presets.viewports;
  const viewport = viewports.find(({ id }) => id === selected.viewportId);
  const userAgent = presets.userAgents.find(
    ({ id }) => id === selected.userAgentId,
  );
  const preview = useMemo(
    () =>
      tabId === undefined
        ? undefined
        : { tabId, viewport, userAgent: userAgent?.userAgent ?? null },
    [tabId, viewport, userAgent],
  );

  function select(kind: keyof typeof defaultPreview, id: string) {
    if (tabId !== undefined)
      setBrowserPreview(tabId, { ...selected, [kind]: id });
  }

  return {
    viewports,
    userAgents: presets.userAgents,
    viewport,
    userAgent,
    preview,
    select,
  };
}

const selectStyle =
  "h-8 w-full min-w-0 truncate rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";

export function BrowserEmulationControls({
  controls,
  disabledReason,
  onManagePresets,
}: {
  controls: ReturnType<typeof useBrowserEmulation>;
  disabledReason: string | undefined;
  onManagePresets: () => void;
}) {
  const { viewports, userAgents, viewport, userAgent, select } = controls;
  const disabled = Boolean(disabledReason);
  return (
    <fieldset
      id="browser-device-preview"
      aria-label="Device preview"
      className="shrink-0 border-b border-border px-3 py-2"
    >
      <div className="grid gap-2 @md:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          Viewport
          <select
            className={selectStyle}
            disabled={disabled}
            value={viewport?.id ?? native}
            onChange={(event) => select("viewportId", event.target.value)}
          >
            <option value={native}>Fit browser pane</option>
            {viewports.map(({ id, name, width, height }) => (
              <option key={id} value={id}>
                {name} · {width} × {height}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          User agent
          <select
            className={selectStyle}
            disabled={disabled}
            value={userAgent?.id ?? native}
            onChange={(event) => select("userAgentId", event.target.value)}
          >
            <option value={native}>Browser default</option>
            {userAgents.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <p className="text-xs text-muted-foreground">
          {disabledReason ?? "Changing the user agent reloads this tab."}
        </p>
        <Button
          size="sm"
          variant="link"
          className="px-0"
          onClick={onManagePresets}
        >
          Manage presets
        </Button>
      </div>
    </fieldset>
  );
}
