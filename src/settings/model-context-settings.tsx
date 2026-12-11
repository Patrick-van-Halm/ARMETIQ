import { useId, useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  ModelSettings,
  ModelSettingsChange,
} from "../engine/pi-workspace-state";
import { modelKey } from "../models/favorite-models";

type Choice = ModelSettings["models"][number];
type SaveLimit = (change: ModelSettingsChange) => Promise<boolean>;

export function ModelContextSettings({
  settings,
  disabled,
  nameOf,
  onSave,
}: {
  settings: ModelSettings;
  disabled: boolean;
  nameOf: (provider: string) => string;
  onSave: SaveLimit;
}) {
  const selectId = useId();
  const [modelId, setModelId] = useState("");
  const { models, active } = settings;
  const selected =
    models.find((model) => modelKey(model) === modelId) ??
    (active && models.find((model) => modelKey(model) === modelKey(active))) ??
    models[0];
  if (!selected) return null;

  return (
    <section className="mb-5 rounded-lg border border-border bg-card p-4">
      <h3 className="text-sm font-semibold">Model context limits</h3>
      <p className="mt-1 mb-3 text-sm text-muted-foreground">
        Lower a model’s limit to start automatic compaction sooner.
      </p>
      <div className="max-w-md">
        <Label className="mb-1" htmlFor={selectId}>
          Model
        </Label>
        <OptionSelect
          id={selectId}
          value={modelKey(selected)}
          options={models.map((model) => ({
            value: modelKey(model),
            label: model.name,
            group: nameOf(model.provider),
          }))}
          onValueChange={setModelId}
        />
      </div>
      <LimitForm
        key={modelKey(selected)}
        model={selected}
        disabled={disabled}
        onSave={onSave}
      />
    </section>
  );
}

function LimitForm({
  model,
  disabled,
  onSave,
}: {
  model: Choice;
  disabled: boolean;
  onSave: SaveLimit;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? model.contextLimit?.toString() ?? "";
  const {
    provider,
    id: modelId,
    contextWindow,
    minimumContextWindow,
    contextLimit,
  } = model;
  const tokens = value === "" ? null : Number(value);
  const save = (tokens: number | null) =>
    onSave({ kind: "context", provider, id: modelId, tokens });
  return (
    <form
      className="mt-3 max-w-md"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && tokens !== contextLimit) void save(tokens);
      }}
    >
      <Label htmlFor={id} className="mb-1">
        Context limit (tokens)
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          type="number"
          min={minimumContextWindow}
          max={contextWindow}
          step={1}
          className="min-w-28 flex-1"
          value={value}
          placeholder={String(contextWindow)}
          disabled={disabled}
          aria-describedby={`${id}-help`}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          disabled={disabled || tokens === contextLimit}
        >
          Save limit
        </Button>
        {contextLimit !== null && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => {
              setDraft(null);
              void save(null);
            }}
          >
            Use model default
          </Button>
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground" id={`${id}-help`}>
        Configured: {(contextLimit ?? contextWindow).toLocaleString()} tokens.{" "}
        Model default: {contextWindow.toLocaleString()}. Pi reserves room for
        replies.
      </p>
    </form>
  );
}
