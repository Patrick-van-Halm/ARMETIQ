import { useMemo, useState, useSyncExternalStore } from "react";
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
  const [comparison, setComparison] = useState<{
    a: string;
    b: string;
    showing: "a" | "b";
  }>();
  function updateComparison(side: "a" | "b", id: string) {
    if (!comparison) return;
    setComparison({ ...comparison, [side]: id, showing: side });
    select("viewportId", id);
  }
  const viewportOptions = viewports.map(({ id, name, width, height }) => (
    <option key={id} value={id}>
      {name} · {width} × {height}
    </option>
  ));
  return (
    <fieldset
      id="browser-device-preview"
      aria-label="Device preview"
      className="shrink-0 border-b border-border px-3 py-2"
    >
      <div className="grid gap-2 @md:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          {comparison ? "Viewport A" : "Viewport"}
          <select
            className={selectStyle}
            disabled={disabled}
            value={comparison?.a ?? viewport?.id ?? native}
            onChange={(event) =>
              comparison
                ? updateComparison("a", event.target.value)
                : select("viewportId", event.target.value)
            }
          >
            <option value={native}>Fit browser pane</option>
            {viewportOptions}
          </select>
        </label>
        {comparison ? (
          <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
            Viewport B
            <select
              className={selectStyle}
              disabled={disabled}
              value={comparison.b}
              onChange={(event) => updateComparison("b", event.target.value)}
            >
              <option value={native}>Fit browser pane</option>
              {viewportOptions}
            </select>
          </label>
        ) : (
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
        )}
      </div>
      {comparison && (
        <fieldset
          className="mt-2 flex flex-wrap items-center gap-1"
          aria-label="Switch live viewport"
        >
          <Button
            size="sm"
            variant={comparison.showing === "a" ? "secondary" : "ghost"}
            aria-pressed={comparison.showing === "a"}
            disabled={disabled}
            onClick={() => updateComparison("a", comparison.a)}
          >
            View A
          </Button>
          <Button
            size="sm"
            variant={comparison.showing === "b" ? "secondary" : "ghost"}
            aria-pressed={comparison.showing === "b"}
            disabled={disabled}
            onClick={() => updateComparison("b", comparison.b)}
          >
            View B
          </Button>
        </fieldset>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <p className="text-xs text-muted-foreground">
          {disabledReason ??
            (comparison
              ? "Switch between sizes without reloading the page."
              : "Changing the user agent reloads this tab.")}
        </p>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => {
            if (comparison) setComparison(undefined);
            else {
              const a = viewport?.id ?? native;
              const b = viewports.find(({ id }) => id !== a)?.id ?? native;
              setComparison({ a, b, showing: "a" });
            }
          }}
        >
          {comparison ? "Done comparing" : "Compare sizes"}
        </Button>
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
