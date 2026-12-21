import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  AgentCase,
  AgentProfile,
  AgentRole,
  AgentTarget,
  ModelSettings,
} from "../../engine/pi-workspace-state";
import { modelKey } from "../../models/favorite-models";
import { canSetRouteNext, draftWorkflow, saveWorkflow } from "./agent-flow";
import { AgentFlowCase } from "./agent-flow-case";
import { AgentFlowEditor } from "./agent-flow-editor";
import { quotaIssue, quotaNote } from "./agent-quota-fields";
import {
  AgentSubagentFields,
  validSubagentMax,
  withSubagent,
} from "./agent-subagent-fields";
import { AgentTargetFields, targetFor } from "./agent-target-fields";
import { ValidatorReports } from "./validator-reports";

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
  const [{ cases, routes }, setWorkflow] = useState(() =>
    draftWorkflow(profile),
  );
  const [selected, setSelected] = useState("");
  const [confirming, setConfirming] = useState(false);
  const selectedCase = cases.find(({ key }) => key === selected);
  const role = routes.some(({ agent }) => agent === selected)
    ? "agent"
    : "validator";

  const modelFor = (target: AgentTarget) =>
    models.find((model) => modelKey(model) === modelKey(target));
  const modelLabel = (target: AgentTarget) =>
    `${modelFor(target)?.name ?? target.id} · ${nameOf(target.provider)}`;
  const roleValid = ({ subagent, ...target }: AgentRole) =>
    Boolean(modelFor(target)) &&
    (!subagent ||
      (modelFor({ ...subagent, speed: subagent.speed ?? "default" }) &&
        validSubagentMax(subagent.max)));
  const nameCounts = new Map<string, number>();
  for (const { value } of cases) {
    const lower = value.name.trim().toLowerCase();
    nameCounts.set(lower, (nameCounts.get(lower) ?? 0) + 1);
  }
  const duplicate = (value: string) =>
    Boolean(value.trim()) &&
    (nameCounts.get(value.trim().toLowerCase()) ?? 0) > 1;
  const nodes = new Map(
    cases.map(({ key, value }) => [
      key,
      {
        name:
          value.name.trim() ||
          (routes.some(({ agent }) => agent === key)
            ? "New agent"
            : "New validator"),
        model: modelLabel(value),
        note: quotaNote(value, models),
        invalid:
          !value.name.trim() ||
          duplicate(value.name) ||
          !value.description.trim() ||
          !roleValid(value) ||
          Boolean(quotaIssue(value, models)),
      },
    ]),
  );
  const orchestratorValid = roleValid(orchestrator);
  const valid =
    name.trim() &&
    orchestratorValid &&
    [...nodes.values()].every(({ invalid }) => !invalid);
  const addAgentId = `${id}-add-agent`;

  function focus(field: string) {
    requestAnimationFrame(() => document.getElementById(field)?.focus());
  }

  function changeValidators(
    agent: string,
    change: (validators: string[]) => string[],
  ) {
    setWorkflow((current) => ({
      ...current,
      routes: current.routes.map((route) =>
        route.agent === agent
          ? { ...route, validators: change(route.validators) }
          : route,
      ),
    }));
  }

  function changeNext(agent: string, next: string | undefined) {
    setWorkflow((current) => {
      const agents = new Map(
        current.routes.map((route) => [route.agent, route]),
      );
      if (!canSetRouteNext(agents, agent, next)) return current;
      return {
        ...current,
        routes: current.routes.map((route) =>
          route.agent === agent
            ? { agent, validators: route.validators, ...(next && { next }) }
            : route,
        ),
      };
    });
  }

  function addCase(role: "agent" | "validator") {
    const model = modelFor(orchestrator) ?? models[0];
    if (!model) return;
    const key = `draft:${crypto.randomUUID()}`;
    const value = { ...targetFor(model), name: "", description: "" };
    setWorkflow((current) => ({
      cases: [...current.cases, { key, value }],
      routes:
        role === "agent"
          ? [...current.routes, { agent: key, validators: [] }]
          : current.routes,
    }));
    setSelected(key);
    focus(`${id}-case-role-name`);
  }

  function updateCase(value: AgentCase) {
    setWorkflow((current) => ({
      ...current,
      cases: current.cases.map((item) =>
        item.key === selected ? { ...item, value } : item,
      ),
    }));
  }

  function removeCase() {
    setWorkflow((current) => ({
      cases: current.cases.filter(({ key }) => key !== selected),
      routes: current.routes
        .filter(({ agent }) => agent !== selected)
        .map(({ agent, validators, next }) => ({
          agent,
          validators: validators.filter((key) => key !== selected),
          ...(next && next !== selected && { next }),
        })),
    }));
    setSelected("");
    focus(addAgentId);
  }

  function moveValidator(agent: string, index: number, direction: -1 | 1) {
    changeValidators(agent, (validators) => {
      const current = validators[index];
      const next = validators[index + direction];
      if (current === undefined || next === undefined) return validators;
      return validators.map((key, position) =>
        position === index
          ? next
          : position === index + direction
            ? current
            : key,
      );
    });
  }

  function confirmDelete(next: boolean) {
    setConfirming(next);
    focus(`${id}-${next ? "keep" : "delete"}`);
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
          ...saveWorkflow({ cases, routes }),
        });
      }}
    >
      <h3 id={`${id}-title`} className="text-sm font-semibold">
        {isNew ? "New agent profile" : "Edit agent profile"}
      </h3>
      <div className="space-y-1">
        <Label htmlFor={`${id}-name`}>Profile name</Label>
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
      <AgentFlowEditor
        routes={routes}
        orchestrator={{
          name: "Orchestrator",
          model: modelLabel(orchestrator),
          invalid: !orchestratorValid,
        }}
        nodes={nodes}
        selected={selected}
        disabled={saving}
        editPanel={`${id}-role`}
        addAgentId={addAgentId}
        onSelect={(key) => {
          setSelected(key);
          focus(`${id}-role-heading`);
        }}
        onAddAgent={models.length ? () => addCase("agent") : undefined}
        onAddValidator={models.length ? () => addCase("validator") : undefined}
        onLinkValidator={(agent, key) =>
          changeValidators(agent, (validators) => [...validators, key])
        }
        onSetNext={changeNext}
        onMoveValidator={moveValidator}
        onUnlinkValidator={(agent, key) =>
          changeValidators(agent, (validators) =>
            validators.filter((validator) => validator !== key),
          )
        }
      />
      <section
        id={`${id}-role`}
        aria-labelledby={`${id}-role-heading`}
        className="space-y-3 border-t border-border pt-3"
      >
        <h4
          id={`${id}-role-heading`}
          tabIndex={-1}
          className="wrap-anywhere text-sm font-medium"
        >
          {selectedCase
            ? `${role === "agent" ? "Agent" : "Validator"}: ${nodes.get(selected)?.name}`
            : "Orchestrator"}
        </h4>
        {selectedCase && role === "validator" && (
          <ValidatorReports
            validator={selected}
            routes={routes}
            names={nodes}
            selected={selectedCase.dependencyKeys}
            disabled={blocked || saving}
            onChange={(dependencyKeys) =>
              setWorkflow((current) => ({
                ...current,
                cases: current.cases.map((item) =>
                  item.key === selected ? { ...item, dependencyKeys } : item,
                ),
              }))
            }
          />
        )}
        {selectedCase &&
          role === "validator" &&
          routes.filter(({ validators }) => validators.includes(selected))
            .length > 1 && (
            <p className="text-sm text-muted-foreground">
              Editing this validator updates every route that uses it.
            </p>
          )}
        {selectedCase ? (
          <AgentFlowCase
            key={selected}
            id={`${id}-case`}
            role={role}
            value={selectedCase.value}
            duplicate={duplicate(selectedCase.value.name)}
            models={models}
            nameOf={nameOf}
            blocked={blocked}
            saving={saving}
            onChange={updateCase}
            onRemove={removeCase}
          />
        ) : (
          <>
            <AgentTargetFields
              target={orchestrator}
              models={models}
              nameOf={nameOf}
              disabled={blocked}
              onChange={(target) =>
                setOrchestrator({ ...orchestrator, ...target })
              }
            />
            <AgentSubagentFields
              parent={orchestrator}
              kind="orchestrator"
              models={models}
              nameOf={nameOf}
              disabled={blocked}
              onChange={(subagent) =>
                setOrchestrator(withSubagent(orchestrator, subagent))
              }
            />
          </>
        )}
      </section>
      {error && <InlineError message={error} />}
      {saving && (
        <p role="status" className="text-sm text-muted-foreground">
          {confirming ? "Deleting profile…" : "Saving profile…"}
        </p>
      )}
      {confirming ? (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-sm">
            Delete <strong className="wrap-anywhere">{profile.name}</strong> and
            its workflow?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" disabled={blocked} onClick={onDelete}>
              Delete profile
            </Button>
            <Button
              id={`${id}-keep`}
              variant="ghost"
              disabled={saving}
              onClick={() => confirmDelete(false)}
            >
              Keep profile
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!valid || blocked}>
              Save profile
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
              Delete profile…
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
