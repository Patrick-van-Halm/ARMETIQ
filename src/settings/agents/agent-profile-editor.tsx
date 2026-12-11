import { Plus } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type {
  AgentCase,
  AgentProfile,
  AgentTarget,
  ModelSettings,
} from "../../engine/pi-workspace-state";
import { modelKey } from "../../models/favorite-models";
import { AgentTargetFields, targetFor } from "./agent-target-fields";

type CaseDraft = { key: string; value: AgentCase };

export function AgentProfileEditor({
  profile,
  isNew,
  models,
  nameOf,
  blocked,
  saving,
  error,
  onCancel,
  onSave,
  onDelete,
}: {
  profile: AgentProfile;
  isNew: boolean;
  models: ModelSettings["models"];
  nameOf: (provider: string) => string;
  blocked: boolean;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (agent: AgentProfile) => void;
  onDelete: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(profile.name);
  const [orchestrator, setOrchestrator] = useState(profile.orchestrator);
  const [cases, setCases] = useState<CaseDraft[]>(() =>
    profile.cases.map((value) => ({ key: crypto.randomUUID(), value })),
  );
  const [confirming, setConfirming] = useState(false);
  const connected = (target: AgentTarget) =>
    models.some((model) => modelKey(model) === modelKey(target));
  const valid =
    name.trim() &&
    connected(orchestrator) &&
    cases.every(
      ({ value }) =>
        value.name.trim() && value.description.trim() && connected(value),
    );

  function addCase() {
    const model =
      models.find((model) => modelKey(model) === modelKey(orchestrator)) ??
      models[0];
    if (!model) return;
    const key = crypto.randomUUID();
    setCases([
      ...cases,
      { key, value: { ...targetFor(model), name: "", description: "" } },
    ]);
    requestAnimationFrame(() =>
      document.getElementById(`${id}-${key}-name`)?.focus(),
    );
  }

  function confirmDelete(next: boolean) {
    setConfirming(next);
    requestAnimationFrame(() =>
      document.getElementById(`${id}-${next ? "keep" : "delete"}`)?.focus(),
    );
  }

  return (
    <form
      className="space-y-4 rounded-lg border border-border bg-card p-4"
      aria-labelledby={`${id}-title`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || blocked || confirming) return;
        onSave({
          id: profile.id,
          name: name.trim(),
          orchestrator,
          cases: cases.map(({ value }) => ({
            ...value,
            name: value.name.trim(),
            description: value.description.trim(),
          })),
        });
      }}
    >
      <h3 id={`${id}-title`} className="text-sm font-semibold">
        {isNew ? "New agent" : "Edit agent"}
      </h3>
      <div className="space-y-1">
        <Label htmlFor={`${id}-name`}>Agent name</Label>
        <Input
          id={`${id}-name`}
          ref={focusName}
          value={name}
          placeholder="e.g. Coding partner"
          required
          disabled={saving}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <fieldset className="min-w-0 border-t border-border pt-3">
        <legend className="pr-2 text-sm font-medium">Orchestrator</legend>
        <p className="mb-2 text-sm text-muted-foreground">
          This model leads the conversation and can delegate to the cases below.
        </p>
        <AgentTargetFields
          target={orchestrator}
          models={models}
          nameOf={nameOf}
          disabled={blocked}
          onChange={setOrchestrator}
        />
      </fieldset>
      <section
        aria-labelledby={`${id}-cases`}
        className="space-y-3 border-t border-border pt-3"
      >
        <div>
          <h4 id={`${id}-cases`} className="text-sm font-medium">
            Cases
          </h4>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Optional. Describe when the orchestrator should delegate to each
            model.
          </p>
        </div>
        {cases.map(({ key, value }, index) => {
          const field = `${id}-${key}`;
          const update = (next: AgentCase) =>
            setCases(
              cases.map((item) =>
                item.key === key ? { key, value: next } : item,
              ),
            );
          return (
            <fieldset
              key={key}
              className="min-w-0 space-y-3 border-t border-border pt-2"
            >
              <legend className="pr-2 text-xs font-medium text-muted-foreground">
                Case {index + 1}
              </legend>
              <div className="space-y-1">
                <Label htmlFor={`${field}-name`}>Case name</Label>
                <Input
                  id={`${field}-name`}
                  value={value.name}
                  placeholder="e.g. Review"
                  required
                  disabled={saving}
                  onChange={(event) =>
                    update({ ...value, name: event.target.value })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${field}-description`}>When to use</Label>
                <Textarea
                  id={`${field}-description`}
                  value={value.description}
                  placeholder="e.g. Review a diff for bugs before merging."
                  required
                  disabled={saving}
                  onChange={(event) =>
                    update({ ...value, description: event.target.value })
                  }
                />
              </div>
              <AgentTargetFields
                target={value}
                models={models}
                nameOf={nameOf}
                disabled={blocked}
                onChange={(target) => update({ ...value, ...target })}
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove case ${index + 1}`}
                disabled={saving}
                onClick={() => {
                  setCases(cases.filter((item) => item.key !== key));
                  document.getElementById(`${id}-add-case`)?.focus();
                }}
              >
                Remove case
              </Button>
            </fieldset>
          );
        })}
        <Button
          id={`${id}-add-case`}
          size="sm"
          variant="outline"
          disabled={saving || !models.length}
          onClick={addCase}
        >
          <Plus aria-hidden="true" />
          Add case
        </Button>
      </section>
      {error && <InlineError message={error} />}
      {saving && (
        <p role="status" className="text-sm text-muted-foreground">
          {confirming ? "Deleting agent…" : "Saving agent…"}
        </p>
      )}
      {confirming ? (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-sm">
            Delete <strong className="wrap-anywhere">{profile.name}</strong> and
            its cases?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="destructive"
              disabled={blocked}
              onClick={onDelete}
            >
              Delete agent
            </Button>
            <Button
              id={`${id}-keep`}
              variant="ghost"
              disabled={saving}
              onClick={() => confirmDelete(false)}
            >
              Keep agent
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!valid || blocked}>
              Save agent
            </Button>
            <Button variant="ghost" disabled={saving} onClick={onCancel}>
              Cancel
            </Button>
          </div>
          {!isNew && (
            <Button
              id={`${id}-delete`}
              variant="ghost"
              disabled={saving}
              onClick={() => confirmDelete(true)}
            >
              Delete agent…
            </Button>
          )}
        </div>
      )}
    </form>
  );
}

function focusName(node: HTMLInputElement | null) {
  node?.focus();
}
