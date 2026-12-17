import { useEffect } from "react";
import { OptionSelect } from "@/components/option-select";
import { useToast } from "../components/ui/toast";
import {
  formatEffort,
  type ModelSettings,
  type ModelSettingsChange,
} from "../engine/pi-workspace-state";
import {
  type ModelChoice,
  modelKey,
  useFavoriteModels,
} from "../models/favorite-models";
import { applicableModelDefaults, same } from "../models/model-choice";
import { ModelPicker } from "../models/model-picker";
import { modelHotkeyHint, useModelHotkeys } from "../models/use-model-hotkeys";
import { readProviderDefaults } from "../settings/provider-defaults";
import { SpeedControl } from "../settings/speed-control";

const pickerId = "composer-model-picker";
const noSettings: ModelSettings = {
  skills: null,
  models: [],
  active: null,
  agents: [],
  activeAgentId: null,
  activeContextWindow: null,
  supportsImages: false,
  efforts: [],
  effort: "",
  speed: "default",
};
// The last loaded settings stand in, disabled, while the next Pi engine starts.
let lastSettings = noSettings;

// Quiet triggers for the composer toolbar, so the message stays the focus.
const settingsTriggerClass =
  "h-7 w-auto max-w-44 border-transparent bg-transparent px-1.5 text-xs text-muted-foreground shadow-none hover:bg-accent hover:text-foreground dark:border-transparent dark:bg-transparent dark:hover:bg-accent";

export function ModelControls({
  settings,
  disabled,
  nameOf,
  onChange,
}: {
  settings: ModelSettings | null;
  disabled: boolean;
  nameOf: (provider: string) => string;
  onChange: (change: ModelSettingsChange) => void;
}) {
  const pending = settings === null;
  useEffect(() => {
    if (settings) lastSettings = settings;
  }, [settings]);
  const { models, active, agents, activeAgentId, efforts, effort, speed } =
    settings ?? lastSettings;
  const agentActive = activeAgentId !== null;
  const locked = disabled || pending;
  const toast = useToast();
  const favorites = useFavoriteModels();
  const selected = models.find((model) => active && same(model, active));
  // While providers load, no model is selected and the picker stays locked.
  const current = selected && !pending ? modelKey(selected) : "";

  function select(model: ModelChoice) {
    // Another provider starts from that provider's saved defaults.
    const saved =
      model.provider === active?.provider
        ? undefined
        : readProviderDefaults()[model.provider];
    onChange({
      kind: "model",
      provider: model.provider,
      id: model.id,
      ...applicableModelDefaults(model, saved),
    });
  }

  useModelHotkeys({
    enabled: !locked && (models.length > 0 || agents.length > 0),
    cyclingEnabled: !agentActive && models.length > 0,
    models,
    favorites,
    current,
    nameOf,
    openPicker: () => document.getElementById(pickerId)?.click(),
    onSelect: select,
    onNoFavorites: () =>
      toast.show({
        id: "model-cycle",
        tone: "info",
        message: "No favorite models yet",
        detail:
          "Open the model list (Ctrl+M) and press Ctrl+D or the star to add one.",
      }),
  });

  if (!pending && !models.length && !agents.length) return null;
  return (
    <fieldset
      disabled={locked}
      className="flex min-w-0 flex-wrap items-center gap-0.5"
    >
      <legend className="sr-only">Model settings</legend>
      <ModelPicker
        id={pickerId}
        models={models}
        value={current}
        agents={{
          options: agents,
          activeId: pending ? null : activeAgentId,
          onSelect: (id) => onChange({ kind: "agent", id }),
        }}
        nameOf={nameOf}
        label={pending ? "Loading models…" : "Model"}
        shortcut="Ctrl+M"
        hint={
          agentActive
            ? "Choose a model to change effort or speed"
            : modelHotkeyHint
        }
        disabled={locked}
        triggerClassName={`${settingsTriggerClass} max-w-52`}
        onChange={(model) => {
          if (model) select(model);
        }}
      />
      {!agentActive && (efforts.length > 0 || pending) && (
        <OptionSelect
          label="Reasoning effort"
          size="sm"
          className={settingsTriggerClass}
          value={efforts.includes(effort) ? effort : ""}
          placeholder="Effort"
          disabled={locked}
          options={efforts.map((level) => ({
            value: level,
            label: formatEffort(level),
          }))}
          onValueChange={(level) => onChange({ kind: "effort", level })}
        />
      )}
      {!agentActive && (pending || Boolean(selected?.speeds.length)) && (
        <SpeedControl
          provider={selected?.provider ?? ""}
          speeds={selected?.speeds ?? []}
          value={speed}
          disabled={locked}
          size="sm"
          className={settingsTriggerClass}
          onChange={(next) => onChange({ kind: "speed", speed: next })}
        />
      )}
    </fieldset>
  );
}
