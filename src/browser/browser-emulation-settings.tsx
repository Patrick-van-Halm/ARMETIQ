import { Plus } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  isPresetUserAgent,
  isViewportSize,
  maxUserAgentLength,
  maxViewportSize,
  minViewportSize,
  removeBrowserEmulationPreset,
  saveBrowserEmulationPreset,
  type UserAgentPreset,
  useCustomBrowserEmulationPresets,
  type ViewportPreset,
} from "./browser-emulation-presets";

type Preset = ViewportPreset | UserAgentPreset;
type Kind = "viewport" | "user agent";

function focusName(input: HTMLInputElement | null) {
  input?.focus();
}

function PresetForm({
  kind,
  preset,
  onClose,
}: {
  kind: Kind;
  preset?: Preset;
  onClose: () => void;
}) {
  const fields = useId();
  const viewport = preset && "width" in preset ? preset : undefined;
  const [mobile, setMobile] = useState(viewport?.mobile ?? false);
  const [error, setError] = useState("");

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    if (!name) {
      setError("Enter a name for this preset.");
      return;
    }

    const id = preset?.id ?? `custom-${crypto.randomUUID()}`;
    if (kind === "viewport") {
      const width = Number(data.get("width"));
      const height = Number(data.get("height"));
      if (!isViewportSize(width) || !isViewportSize(height)) {
        setError(
          `Enter a whole number between ${minViewportSize} and ${maxViewportSize} CSS pixels for both dimensions.`,
        );
        return;
      }
      saveBrowserEmulationPreset({ id, name, width, height, mobile });
    } else {
      const userAgent = data.get("userAgent");
      if (!isPresetUserAgent(userAgent)) {
        setError(
          `Enter a user agent with 1 to ${maxUserAgentLength} printable ASCII characters (no line breaks).`,
        );
        return;
      }
      saveBrowserEmulationPreset({ id, name, userAgent });
    }
    onClose();
  }

  return (
    <form
      noValidate
      onSubmit={save}
      className="space-y-3 rounded-lg border border-border bg-card p-4"
    >
      <div className="space-y-1">
        <Label htmlFor={`${fields}-name`}>Preset name</Label>
        <Input
          ref={focusName}
          id={`${fields}-name`}
          name="name"
          defaultValue={preset?.name}
          required
        />
      </div>
      {kind === "viewport" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {(["width", "height"] as const).map((dimension) => (
              <div key={dimension} className="space-y-1">
                <Label htmlFor={`${fields}-${dimension}`}>
                  {dimension === "width" ? "Width" : "Height"} (CSS px)
                </Label>
                <Input
                  id={`${fields}-${dimension}`}
                  name={dimension}
                  type="number"
                  min={minViewportSize}
                  max={maxViewportSize}
                  defaultValue={viewport?.[dimension]}
                  required
                />
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor={`${fields}-mobile`}>
              Use mobile viewport behavior
            </Label>
            <Switch
              id={`${fields}-mobile`}
              checked={mobile}
              onCheckedChange={setMobile}
            />
          </div>
        </>
      ) : (
        <div className="space-y-1">
          <Label htmlFor={`${fields}-user-agent`}>User agent string</Label>
          <Textarea
            id={`${fields}-user-agent`}
            name="userAgent"
            defaultValue={
              preset && "userAgent" in preset ? preset.userAgent : ""
            }
            required
          />
        </div>
      )}
      {error && <InlineError compact message={error} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit">{preset ? "Save changes" : "Save preset"}</Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function PresetGroup({
  kind,
  presets,
}: {
  kind: Kind;
  presets: readonly Preset[];
}) {
  const heading = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<string | null>(null);

  function closeEditor() {
    setEditing(null);
    addButton.current?.focus();
  }

  return (
    <section aria-labelledby={heading} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={heading} className="text-sm font-semibold">
          Custom {kind} presets
        </h3>
        <Button
          ref={addButton}
          size="sm"
          variant="outline"
          onClick={() => setEditing("new")}
          aria-expanded={editing === "new"}
        >
          <Plus aria-hidden="true" />
          Add {kind}
        </Button>
      </div>
      {editing === "new" && <PresetForm kind={kind} onClose={closeEditor} />}
      {presets.length === 0 ? (
        editing !== "new" && (
          <p className="text-sm text-muted-foreground">
            No custom {kind} presets yet.
          </p>
        )
      ) : (
        <ul className="divide-y divide-border border-y border-border">
          {presets.map((preset) => (
            <li key={preset.id} className="py-2">
              {editing === preset.id ? (
                <PresetForm kind={kind} preset={preset} onClose={closeEditor} />
              ) : (
                <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                  <div className="min-w-0 flex-1 basis-32">
                    <p className="wrap-anywhere text-sm font-medium">
                      {preset.name}
                    </p>
                    <p className="break-all text-xs text-muted-foreground">
                      {"width" in preset
                        ? `${preset.width} × ${preset.height} · ${preset.mobile ? "Mobile" : "Desktop"}`
                        : preset.userAgent}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Edit ${preset.name}`}
                      onClick={() => setEditing(preset.id)}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${preset.name}`}
                      onClick={() => {
                        removeBrowserEmulationPreset(preset.id);
                        addButton.current?.focus();
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function BrowserEmulationSettings() {
  const custom = useCustomBrowserEmulationPresets();
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-sm font-semibold">Responsive design</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Custom presets appear alongside built-in presets in the browser’s
          responsive design controls. Choose a viewport size and user agent
          independently.
        </p>
      </div>
      <PresetGroup
        kind="viewport"
        presets={custom.filter((item) => "width" in item)}
      />
      <PresetGroup
        kind="user agent"
        presets={custom.filter((item) => "userAgent" in item)}
      />
    </div>
  );
}
