import { Plus } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import {
  type AgentProfile,
  canChangeSession,
  canUseSession,
  type ModelSettingsChange,
} from "../../engine/pi-workspace-state";
import type { usePiWorkspace } from "../../engine/use-pi-workspace";
import { modelKey } from "../../models/favorite-models";
import { useProviderNames } from "../../models/use-provider-names";
import { AgentProfileEditor } from "./agent-profile-editor";
import { targetFor } from "./agent-target-fields";

type Pi = ReturnType<typeof usePiWorkspace>;

export function AgentSettings({
  pi,
  active,
  openProviders,
}: {
  pi: Pi;
  active: boolean;
  openProviders: () => void;
}) {
  const id = useId();
  const { state, listProviders, startProviderSetup, loadModelSettings } = pi;
  const { modelSettings, modelSettingsError, session, startError } = state;
  const models = modelSettings?.models ?? [];
  const agents = modelSettings?.agents ?? [];
  const [draft, setDraft] = useState<{
    profile: AgentProfile;
    isNew: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const nameOf = useProviderNames(
    active && Boolean(modelSettings),
    models.length,
    listProviders,
  );
  const needsProcess =
    active && !session && !startError && canChangeSession(state);
  useEffect(() => {
    if (needsProcess) void startProviderSetup();
  }, [needsProcess, startProviderSetup]);

  const defaultModel =
    models.find(
      (model) =>
        modelSettings?.active &&
        modelKey(model) === modelKey(modelSettings.active),
    ) ?? models[0];
  const blocked =
    saving || !session?.connected || !session.ready || !canUseSession(state);
  const unavailable = startError?.message ?? modelSettingsError;

  function closeEditor(focusId: string) {
    setDraft(null);
    requestAnimationFrame(() => document.getElementById(focusId)?.focus());
  }

  async function commit(change: ModelSettingsChange, focusId: string) {
    setSaving(true);
    try {
      if (await loadModelSettings(change)) closeEditor(focusId);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id={`${id}-heading`}
            className="text-lg font-semibold tracking-tight"
          >
            Agents
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Create agent profiles and their workflows to use in chat.
          </p>
        </div>
        {!draft && defaultModel && (
          <Button
            id={`${id}-new`}
            onClick={() =>
              setDraft({
                isNew: true,
                profile: {
                  id: crypto.randomUUID(),
                  name: "",
                  orchestrator: targetFor(defaultModel),
                  cases: [],
                },
              })
            }
          >
            <Plus aria-hidden="true" />
            New agent
          </Button>
        )}
      </div>
      {unavailable && !draft && (
        <InlineError
          message={unavailable}
          action={
            !modelSettings
              ? {
                  label: "Try again",
                  disabled: !canChangeSession(state),
                  onClick: () =>
                    void (session?.connected
                      ? loadModelSettings()
                      : startProviderSetup()),
                }
              : undefined
          }
        />
      )}
      {!modelSettings && !unavailable && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading agents…
        </p>
      )}
      {modelSettings && !defaultModel && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Connect a model provider to create an agent.
          </p>
          <Button variant="outline" size="sm" onClick={openProviders}>
            Open providers
          </Button>
        </div>
      )}
      {state.run && !saving && (
        <p role="status" className="text-sm text-muted-foreground">
          You can save agent changes when the current run finishes.
        </p>
      )}
      {draft ? (
        <AgentProfileEditor
          profile={draft.profile}
          isNew={draft.isNew}
          models={models}
          nameOf={nameOf}
          blocked={blocked}
          saving={saving}
          error={unavailable}
          onCancel={() =>
            closeEditor(`${id}-${draft.isNew ? "new" : draft.profile.id}`)
          }
          onSave={(agent) =>
            void commit({ kind: "saveAgent", agent }, `${id}-${agent.id}`)
          }
          onDelete={() =>
            void commit(
              { kind: "deleteAgent", id: draft.profile.id },
              `${id}-new`,
            )
          }
        />
      ) : agents.length > 0 ? (
        <ul className="divide-y divide-border">
          {agents.map((profile) => {
            const model = models.find(
              (model) => modelKey(model) === modelKey(profile.orchestrator),
            );
            return (
              <li
                key={profile.id}
                className="flex items-center justify-between gap-3 py-2"
              >
                <div className="min-w-0">
                  <p className="wrap-anywhere text-sm font-medium">
                    {profile.name}
                  </p>
                  <p className="wrap-anywhere text-xs text-muted-foreground">
                    {model?.name ?? profile.orchestrator.id} ·{" "}
                    {profile.flow?.routes.length ?? profile.cases.length}{" "}
                    {(profile.flow?.routes.length ?? profile.cases.length) === 1
                      ? "agent"
                      : "agents"}
                  </p>
                </div>
                <Button
                  id={`${id}-${profile.id}`}
                  size="sm"
                  variant="outline"
                  aria-label={`Edit ${profile.name}`}
                  onClick={() => setDraft({ profile, isNew: false })}
                >
                  Edit
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        defaultModel && (
          <p className="text-sm text-muted-foreground">No agents yet.</p>
        )
      )}
    </section>
  );
}
