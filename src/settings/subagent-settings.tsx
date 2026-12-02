import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { InlineError } from "../components/ui/inline-error";
import {
  effortOrder,
  formatEffort,
  type ModelSettings,
} from "../engine/pi-workspace-state";
import { ModelPicker } from "../models/model-picker";
import { SpeedControl } from "./speed-control";

type ModelKey = { provider: string; id: string };
type Saved = Partial<ModelKey> & {
  enabled: boolean;
  effort?: string;
  speed?: string;
};

const keyOf = (model: Partial<ModelKey> | null) =>
  model?.provider && model.id ? `${model.provider}/${model.id}` : "";

const fieldLabelClass = "mb-1 text-xs font-normal text-muted-foreground";

// The speed that will run: Ultrafast falls back to Fast, and Fast to Normal.
function runningSpeed(saved: string | undefined, speeds: string[]): string {
  if (!saved) return "";
  if (saved === "ultrafast" && !speeds.includes(saved)) {
    return runningSpeed("fast", speeds);
  }
  return saved === "default" || speeds.includes(saved) ? saved : "default";
}

export function SubagentSettings({
  models,
  nameOf,
}: {
  models: ModelSettings["models"];
  nameOf: (provider: string) => string;
}) {
  const id = useId();
  const [settings, setSettings] = useState<Saved | null>(null);
  const [saving, setSaving] = useState(false);
  const saved = settings ?? { enabled: false };
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<Saved>("subagent_settings").then(setSettings, (reason) =>
      setError(String(reason)),
    );
  }, []);

  function save(next: Saved) {
    setError(null);
    setSaving(true);
    invoke("set_subagent_settings", { settings: next })
      .then(
        () => setSettings(next),
        (reason) => setError(String(reason)),
      )
      .finally(() => setSaving(false));
  }

  // A saved model that is no longer connected falls back to Automatic.
  const selected = models.find((choice) => keyOf(choice) === keyOf(saved));
  const efforts = selected
    ? selected.efforts
    : effortOrder.filter((level) =>
        models.some((model) => model.efforts.includes(level)),
      );
  const effort =
    saved.effort && efforts.includes(saved.effort) ? saved.effort : "";
  // Speeds the chosen model has on this account; with Automatic, any connected model's.
  const speeds = selected
    ? selected.speeds
    : ["fast", "ultrafast"].filter((speed) =>
        models.some((model) => model.speeds.includes(speed)),
      );
  const speed = runningSpeed(saved.speed, speeds);

  function changeModel(model: ModelKey | null) {
    const { provider: _p, id: _i, ...rest } = saved;
    save(model ? { ...rest, provider: model.provider, id: model.id } : rest);
  }

  function changeEffort(value: string) {
    const { effort: _e, ...rest } = saved;
    save(value ? { ...rest, effort: value } : rest);
  }

  function changeSpeed(value: string) {
    const { speed: _s, ...rest } = saved;
    save(value ? { ...rest, speed: value } : rest);
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="@container mt-8">
      <h2 id={`${id}-heading`} className="text-lg font-semibold tracking-tight">
        Subagents
      </h2>
      <fieldset disabled={!settings || saving} className="min-w-0">
        <div className="mt-3 flex max-w-2xl items-center justify-between gap-4 pr-3">
          <div className="min-w-0">
            <Label htmlFor={`${id}-enabled`}>Enable subagents</Label>
            <p
              id={`${id}-description`}
              className="mt-1 text-sm text-muted-foreground"
            >
              Encourage the agent to delegate independent parts of a task.
              Applies to new standalone sessions.
            </p>
          </div>
          <Switch
            id={`${id}-enabled`}
            aria-describedby={`${id}-description`}
            checked={saved.enabled}
            onCheckedChange={(enabled) => save({ ...saved, enabled })}
          />
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          Speeds a model lacks fall back: Ultrafast to Fast, Fast to Normal.
        </p>
        <div className="mt-3 grid max-w-2xl gap-3 @lg:grid-cols-[minmax(0,1fr)_10rem_10rem]">
          <div className="min-w-0">
            <Label htmlFor={`${id}-model`} className={fieldLabelClass}>
              Model
            </Label>
            <ModelPicker
              id={`${id}-model`}
              models={models}
              value={keyOf(selected ?? null)}
              nameOf={nameOf}
              automaticLabel="Automatic (same as session)"
              label="Subagent model"
              onChange={changeModel}
            />
          </div>
          <div className="min-w-0">
            <Label htmlFor={`${id}-effort`} className={fieldLabelClass}>
              Effort
            </Label>
            <OptionSelect
              id={`${id}-effort`}
              value={effort}
              options={[
                { value: "", label: "Same as session" },
                ...efforts.map((level) => ({
                  value: level,
                  label: formatEffort(level),
                })),
              ]}
              onValueChange={changeEffort}
            />
          </div>
          <div className="min-w-0">
            <Label htmlFor={`${id}-speed`} className={fieldLabelClass}>
              Speed
            </Label>
            <SpeedControl
              id={`${id}-speed`}
              provider={selected?.provider ?? ""}
              speeds={speeds}
              value={speed}
              inheritLabel="Same as session"
              className="w-full"
              onChange={changeSpeed}
            />
          </div>
        </div>
      </fieldset>
      {!settings && !error && (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          Loading subagent settings…
        </p>
      )}
      {error && <InlineError className="mt-3" message={error} />}
    </section>
  );
}
