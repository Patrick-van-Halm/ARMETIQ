import { useId } from "react";
import { OptionSelect } from "@/components/option-select";
import { Label } from "@/components/ui/label";
import {
  type AgentTarget,
  formatEffort,
  type ModelSettings,
} from "../../engine/pi-workspace-state";
import { modelKey } from "../../models/favorite-models";
import { ModelPicker } from "../../models/model-picker";
import { SpeedControl } from "../speed-control";

type ModelChoice = ModelSettings["models"][number];
const fieldLabelClass = "mb-1 text-xs font-normal text-muted-foreground";

export function targetFor(model: ModelChoice): AgentTarget {
  return {
    provider: model.provider,
    id: model.id,
    effort: model.efforts.includes("medium")
      ? "medium"
      : (model.efforts[0] ?? "off"),
    speed: "default",
  };
}

export function AgentTargetFields({
  target,
  models,
  nameOf,
  disabled,
  onChange,
}: {
  target: AgentTarget;
  models: ModelChoice[];
  nameOf: (provider: string) => string;
  disabled: boolean;
  onChange: (target: AgentTarget) => void;
}) {
  const id = useId();
  const selected = models.find((model) => modelKey(model) === modelKey(target));
  const efforts = selected?.efforts ?? [];
  const speeds = selected?.speeds ?? [];

  return (
    <div className="space-y-2">
      <div>
        <Label htmlFor={`${id}-model`} className={fieldLabelClass}>
          Model
        </Label>
        <ModelPicker
          id={`${id}-model`}
          label="Model"
          models={models}
          value={modelKey(target)}
          disabled={disabled || !models.length}
          nameOf={nameOf}
          onChange={(model) => {
            if (model) onChange(targetFor(model));
          }}
        />
        {!selected && (
          <p className="mt-1 text-xs text-muted-foreground">
            {target.id} is unavailable. Choose a connected model.
          </p>
        )}
      </div>
      {selected && (efforts.length > 0 || speeds.length > 0) && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {efforts.length > 0 && (
            <div className="min-w-0">
              <Label htmlFor={`${id}-effort`} className={fieldLabelClass}>
                Effort
              </Label>
              <OptionSelect
                id={`${id}-effort`}
                value={target.effort}
                placeholder="Choose effort"
                options={efforts.map((value) => ({
                  value,
                  label: formatEffort(value),
                }))}
                disabled={disabled}
                className="w-full"
                onValueChange={(effort) => onChange({ ...target, effort })}
              />
            </div>
          )}
          {speeds.length > 0 && (
            <div className="min-w-0">
              <Label htmlFor={`${id}-speed`} className={fieldLabelClass}>
                Speed
              </Label>
              <SpeedControl
                id={`${id}-speed`}
                provider={selected.provider}
                value={target.speed}
                speeds={speeds}
                disabled={disabled}
                className="w-full"
                onChange={(speed) => onChange({ ...target, speed })}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
