import { invoke } from "@tauri-apps/api/core";
import { LoaderCircle, Plug, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { errorText } from "../engine/pi-events";
import {
  canChangeSession,
  canConnectProvider,
  canUseSession,
  type ProviderEntry,
} from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { refreshProviderUsage } from "../models/provider-usage";
import { ModelContextSettings } from "./model-context-settings";
import {
  readProviderDefaults,
  writeProviderDefault,
} from "./provider-defaults";
import { ProviderRow } from "./provider-row";
import { SubagentSettings } from "./subagent-settings";

type Pi = ReturnType<typeof usePiWorkspace>;

export function ProviderSettings({ pi, active }: { pi: Pi; active: boolean }) {
  const { state, startProviderSetup, listProviders } = pi;
  const { modelSettings, modelSettingsError } = state;
  const [catalog, setCatalog] = useState<ProviderEntry[]>([]);
  const [defaults, setDefaults] = useState(readProviderDefaults);
  const [refreshing, setRefreshing] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [catalogRevision, setCatalogRevision] = useState(0);
  async function changeConnection(
    action: "refresh" | "disconnect",
    provider?: string,
  ) {
    setRefreshing(true);
    setError("");
    setStatus("");
    try {
      await invoke("provider_settings_action", { action, provider });
      const refreshed = await pi.loadModelSettings();
      setCatalogRevision((previous) => previous + 1);
      if (!refreshed)
        throw new Error(
          "Could not load the updated model list. Try Refresh models again.",
        );
      setStatus(
        action === "refresh"
          ? "Model list refreshed."
          : "ARMETIQ credential removed.",
      );
    } catch (reason) {
      setError(errorText(reason, "The provider setting could not be changed."));
    } finally {
      setRefreshing(false);
    }
  }

  const canConnect = canConnectProvider(state);
  const needsProcess =
    active && !state.session && !state.startError && canChangeSession(state);
  const catalogReady = active && canConnect && Boolean(modelSettings);
  useEffect(() => {
    if (needsProcess) void startProviderSetup();
  }, [needsProcess, startProviderSetup]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload names when connected models change
  useEffect(() => {
    if (!catalogReady) return;
    let current = true;
    listProviders().then(
      (entries) => {
        if (current) setCatalog(entries);
      },
      // Rows fall back to provider IDs, and Connect provider still works.
      () => {
        if (current) setCatalog([]);
      },
    );
    return () => {
      current = false;
    };
  }, [
    catalogReady,
    modelSettings?.models.length,
    listProviders,
    catalogRevision,
  ]);
  // Opening Providers reads every plan's usage again; a busy engine keeps the last readings.
  useEffect(() => {
    if (catalogReady) refreshProviderUsage().catch(() => null);
  }, [catalogReady]);

  const models = modelSettings?.models ?? [];
  const nameOf = (id: string) =>
    catalog.find((entry) => entry.id === id)?.name ?? id;
  const connected = [
    ...new Set([
      ...models.map((model) => model.provider),
      ...catalog.map((entry) => entry.id),
    ]),
  ].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const unavailable = state.startError?.message ?? modelSettingsError;

  return (
    <section aria-labelledby="providers-heading">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="providers-heading"
            className="text-lg font-semibold tracking-tight"
          >
            Providers
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Defaults apply to new sessions.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={!modelSettings || !canConnect || refreshing}
            onClick={() => void changeConnection("refresh")}
          >
            <RefreshCw
              aria-hidden="true"
              className={
                refreshing ? "animate-spin motion-reduce:animate-none" : ""
              }
            />
            {refreshing ? "Updating…" : "Refresh models"}
          </Button>
          <Button
            disabled={!canConnect || refreshing}
            onClick={() => void pi.connectProvider()}
          >
            <Plug aria-hidden="true" /> Connect provider
          </Button>
        </div>
      </div>
      <details className="mb-4 text-sm text-muted-foreground">
        <summary className="cursor-pointer font-medium">
          Connect a local model or compatible endpoint
        </summary>
        <p className="mt-1">
          For Ollama, LM Studio, and compatible proxies, add a provider to
          models.json in the Pi engine’s agent directory for the machine running
          the engine. Supply the endpoint URL, model ID, and an environment
          variable for authentication if required. Then choose Refresh models.
          Keep API keys out of shared configuration.
        </p>
      </details>
      {error && <InlineError className="mb-3" message={error} />}
      {status && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          {status}
        </p>
      )}
      {modelSettings?.fallbackWarning && (
        <p role="status" className="mb-3 text-sm text-warning">
          {modelSettings.fallbackWarning}
        </p>
      )}
      {modelSettings?.choiceExplanation && (
        <p className="mb-3 text-sm text-muted-foreground">
          Current model:{" "}
          {models.find(
            ({ provider, id }) =>
              provider === modelSettings.active?.provider &&
              id === modelSettings.active.id,
          )?.name ?? modelSettings.active?.id}
          . {modelSettings.choiceExplanation}.
        </p>
      )}
      {state.run && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          You can connect a provider when the current run finishes.
        </p>
      )}
      {state.notice?.urgent && state.notice.signIn && (
        <InlineError className="mb-3" message={state.notice.message} />
      )}
      {modelSettings && (
        <ModelContextSettings
          settings={modelSettings}
          disabled={!canUseSession(state)}
          nameOf={nameOf}
          onSave={pi.loadModelSettings}
        />
      )}
      {unavailable ? (
        <InlineError
          message={unavailable}
          action={{
            label: "Try again",
            disabled: !canChangeSession(state),
            onClick: () =>
              void (state.session?.connected
                ? pi.loadModelSettings()
                : startProviderSetup()),
          }}
        />
      ) : !modelSettings ? (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
          />
          Loading providers…
        </p>
      ) : connected.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {connected.map((id) => (
            <ProviderRow
              key={id}
              id={id}
              entry={catalog.find((entry) => entry.id === id)}
              models={models.filter((model) => model.provider === id)}
              saved={defaults[id] ?? {}}
              canConnect={canConnect && canUseSession(state) && !refreshing}
              onConnect={() => void pi.connectProvider(id)}
              onDisconnect={() => void changeConnection("disconnect", id)}
              onChange={(value) => setDefaults(writeProviderDefault(id, value))}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          No providers connected yet.
        </p>
      )}
      <SubagentSettings models={models} nameOf={nameOf} />
    </section>
  );
}
