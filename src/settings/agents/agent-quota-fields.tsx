import { useId } from "react";
import { OptionSelect } from "@/components/option-select";
import { Label } from "@/components/ui/label";
import type { AgentCase, ModelSettings } from "../../engine/pi-workspace-state";
import { modelKey } from "../../models/favorite-models";
import { AgentTargetFields, targetFor } from "./agent-target-fields";

type ModelChoice = ModelSettings["models"][number];
type Quota = NonNullable<AgentCase["onQuota"]>;

const help: Record<"stop" | Quota["kind"], string> = {
  stop: "The flow stops and tells you.",
  wait: "If the limit is hit before the case starts working, waits for the provider's reported reset time while ARMETIQ stays open, then retries once. Stops if no reset time is known. You can cancel the wait.",
  fallback:
    "Retries once on this model if the limit is hit before the case starts working.",
};

/** Sets or removes a case's quota handling; saved cases omit it for the default stop. */
export function withQuota(value: AgentCase, quota: Quota | undefined) {
  const { onQuota: _previous, ...rest } = value;
  return quota ? { ...rest, onQuota: quota } : rest;
}

/** Why a case's quota handling can't be saved, or null when it can. */
export function quotaIssue(
  value: AgentCase,
  models: ModelChoice[],
): string | null {
  const quota = value.onQuota;
  if (quota?.kind !== "fallback") return null;
  const key = modelKey(quota.target);
  if (key === modelKey(value)) return "Choose a different model to switch to.";
  if (!models.some((model) => modelKey(model) === key))
    return "Choose a connected model to switch to.";
  return null;
}

/** Short note for the flow chain, or null for the default stop. */
export function quotaNote(value: AgentCase, models: ModelChoice[]) {
  const quota = value.onQuota;
  if (!quota) return null;
  if (quota.kind === "wait") return "Waits at usage limit";
  const name =
    models.find((model) => modelKey(model) === modelKey(quota.target))?.name ??
    quota.target.id;
  return `Switches to ${name} at usage limit`;
}

export function AgentQuotaFields({
  value,
  models,
  nameOf,
  disabled,
  onChange,
}: {
  value: AgentCase;
  models: ModelChoice[];
  nameOf: (provider: string) => string;
  disabled: boolean;
  onChange: (quota: Quota | undefined) => void;
}) {
  const id = useId();
  const kind = value.onQuota?.kind ?? "stop";
  const issue = quotaIssue(value, models);

  function choose(next: string) {
    if (next === "wait") return onChange({ kind: "wait" });
    if (next !== "fallback") return onChange(undefined);
    const own = modelKey(value);
    const other = models.filter((model) => modelKey(model) !== own);
    const model =
      other.find((model) => model.provider !== value.provider) ?? other[0];
    if (model) onChange({ kind: "fallback", target: targetFor(model) });
  }

  return (
    <div className="space-y-2">
      <div className="max-w-80">
        <Label
          htmlFor={`${id}-kind`}
          className="mb-1 text-xs font-normal text-muted-foreground"
        >
          At usage limit
        </Label>
        <OptionSelect
          id={`${id}-kind`}
          value={kind}
          options={[
            { value: "stop", label: "Stop and tell me" },
            { value: "fallback", label: "Switch to another model" },
            { value: "wait", label: "Wait for the limit to reset" },
          ]}
          disabled={disabled || (kind !== "fallback" && models.length < 2)}
          className="w-full"
          onValueChange={choose}
        />
        <p id={`${id}-help`} className="mt-1 text-xs text-muted-foreground">
          {help[kind]}
        </p>
      </div>
      {value.onQuota?.kind === "fallback" && (
        <div className="ml-2 space-y-1 border-l border-border pl-3">
          <AgentTargetFields
            target={value.onQuota.target}
            models={models}
            nameOf={nameOf}
            disabled={disabled}
            onChange={(target) => onChange({ kind: "fallback", target })}
          />
          {issue && <p className="text-xs text-destructive">{issue}</p>}
        </div>
      )}
    </div>
  );
}
