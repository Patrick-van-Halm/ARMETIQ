import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  AgentRole,
  AgentSubagent,
  ModelSettings,
} from "../../engine/pi-workspace-state";
import { modelKey } from "../../models/favorite-models";
import { AgentTargetFields, targetFor } from "./agent-target-fields";

type ModelChoice = ModelSettings["models"][number];

/** Sets or removes a role's subagent; saved profiles omit the field when off. */
export function withSubagent<T extends AgentRole>(
  role: T,
  subagent: AgentSubagent | undefined,
): T {
  const { subagent: _previous, ...rest } = role;
  return subagent ? { ...role, subagent } : (rest as T);
}

export function validSubagentMax(max: number) {
  return Number.isInteger(max) && max >= 0;
}

/** Off by default; turning it on starts from the parent's model with no limit. */
export function AgentSubagentFields({
  parent,
  kind,
  models,
  nameOf,
  disabled,
  onChange,
}: {
  parent: AgentRole;
  kind: "orchestrator" | "case";
  models: ModelChoice[];
  nameOf: (provider: string) => string;
  disabled: boolean;
  onChange: (subagent: AgentSubagent | undefined) => void;
}) {
  const id = useId();
  const subagent = parent.subagent;
  const invalidMax = subagent !== undefined && !validSubagentMax(subagent.max);

  function toggle(on: boolean) {
    if (!on) return onChange(undefined);
    const model =
      models.find((model) => modelKey(model) === modelKey(parent)) ?? models[0];
    onChange(model ? { ...targetFor(model), max: 0 } : undefined);
  }

  return (
    <div className="space-y-2">
      <div className="flex items-start gap-2">
        <Checkbox
          id={`${id}-on`}
          className="mt-0.5"
          checked={subagent !== undefined}
          disabled={disabled || !models.length}
          aria-describedby={`${id}-on-help`}
          onCheckedChange={(checked) => toggle(checked === true)}
        />
        <div className="min-w-0">
          <Label htmlFor={`${id}-on`} className="text-sm font-normal">
            Allow subagents
          </Label>
          <p id={`${id}-on-help`} className="text-xs text-muted-foreground">
            {kind === "orchestrator"
              ? "Lets the orchestrator start extra helpers outside the workflow."
              : "Lets this role start its own helpers."}
          </p>
        </div>
      </div>
      {subagent && (
        <div className="space-y-2 border-l border-border pl-3 ml-2">
          <AgentTargetFields
            target={{ ...subagent, speed: subagent.speed ?? "default" }}
            models={models}
            nameOf={nameOf}
            disabled={disabled}
            onChange={(target) => onChange({ ...subagent, ...target })}
          />
          <div className="max-w-56">
            <Label
              htmlFor={`${id}-max`}
              className="mb-1 text-xs font-normal text-muted-foreground"
            >
              Max subagents
            </Label>
            <Input
              id={`${id}-max`}
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              value={Number.isNaN(subagent.max) ? "" : subagent.max}
              disabled={disabled}
              aria-invalid={invalidMax || undefined}
              aria-describedby={`${id}-max-help`}
              onChange={(event) =>
                onChange({
                  ...subagent,
                  max:
                    event.target.value === ""
                      ? Number.NaN
                      : event.target.valueAsNumber,
                })
              }
            />
            <p
              id={`${id}-max-help`}
              className={
                invalidMax
                  ? "mt-1 text-xs text-destructive"
                  : "mt-1 text-xs text-muted-foreground"
              }
            >
              {invalidMax
                ? "Enter a whole number, 0 or more."
                : "New helpers per run; follow-ups don't count. 0 means no limit."}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
