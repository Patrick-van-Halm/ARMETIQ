import { LoaderCircle, Plug } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { ExtendingText } from "@/components/ui/extending-text";
import { Label } from "@/components/ui/label";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { InlineError } from "../components/ui/inline-error";
import {
  canChangeSession,
  canConnectProvider,
  canUseSession,
  effortOrder,
  formatEffort,
  type ModelSettings,
  type ProviderEntry,
} from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { refreshProviderUsage } from "../models/provider-usage";
import { useAutoContinueSetting } from "./auto-continue-setting";
import { ModelContextSettings } from "./model-context-settings";
import {
  type ProviderDefault,
  readProviderDefaults,
  writeProviderDefault,
} from "./provider-defaults";
import { ProviderUsageSection } from "./provider-usage-section";
import { SpeedControl } from "./speed-control";
import { SubagentSettings } from "./subagent-settings";

type Pi = ReturnType<typeof usePiWorkspace>;

const fieldLabelClass = "mb-1 text-xs font-normal text-muted-foreground";

const expiryFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function SignInExpiry({ at }: { at: string }) {
  // Settings reloads the provider list when it opens, so the time when the row appears is enough.
  const [now] = useState(Date.now);
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const when = expiryFormat.format(date);
  return date.getTime() > now ? (
    <p className="mt-0.5 text-xs text-muted-foreground">
      Sign-in expires {when}
    </p>
  ) : (
    <p className="mt-0.5 text-xs text-destructive">
      Sign-in expired {when}. Reconnect to keep using it.
    </p>
  );
}

function AutoContinueField({ id }: { id: string }) {
  const [enabled, setEnabled] = useAutoContinueSetting();
  return (
    <div className="mt-3 flex items-start gap-2">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={enabled}
        onCheckedChange={(checked) => setEnabled(checked === true)}
      />
      <div className="min-w-0">
        <Label htmlFor={id} className="text-sm font-normal">
          Auto continue when limit is reached
        </Label>
        <p className="text-xs text-muted-foreground">
          Continues the conversation automatically once the usage limit resets.
        </p>
      </div>
    </div>
  );
}

function ProviderRow({
  id,
  entry,
  models,
  saved,
  canConnect,
  onConnect,
  onChange,
}: {
  id: string;
  entry: ProviderEntry | undefined;
  models: ModelSettings["models"];
  saved: ProviderDefault;
  canConnect: boolean;
  onConnect: () => void;
  onChange: (value: ProviderDefault) => void;
}) {
  const name = entry?.name ?? id;
  const fieldId = useId();
  const selected = models.find((model) => model.id === saved.model);
  const efforts = selected
    ? selected.efforts
    : effortOrder.filter((level) =>
        models.some((model) => model.efforts.includes(level)),
      );
  // With Automatic, offer any speed this provider has; a new session applies it only where supported.
  const speeds = selected
    ? selected.speeds
    : ["fast", "ultrafast"].filter((speed) =>
        models.some((model) => model.speeds.includes(speed)),
      );
  return (
    <li className="p-4">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">
            <ExtendingText>{name}</ExtendingText>
          </h3>
          {entry?.loginExpiresAt && <SignInExpiry at={entry.loginExpiresAt} />}
        </div>
        {entry?.canConnect && (
          <Button
            variant="outline"
            size="sm"
            disabled={!canConnect}
            aria-label={`Reconnect ${name}`}
            onClick={onConnect}
          >
            Reconnect
          </Button>
        )}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_8rem]">
        <div className="min-w-0">
          <Label htmlFor={`${fieldId}-model`} className={fieldLabelClass}>
            Default model
          </Label>
          <OptionSelect
            id={`${fieldId}-model`}
            value={selected?.id ?? ""}
            options={[
              { value: "", label: "Automatic" },
              ...models.map((model) => ({
                value: model.id,
                label: model.name,
              })),
            ]}
            onValueChange={(value) => {
              const model = models.find((item) => item.id === value);
              const { effort, speed } = saved;
              const keepEffort =
                effort && (!model || model.efforts.includes(effort));
              // Premium speed never carries over to a different model.
              const keepSpeed = speed && model?.speeds.includes(speed);
              onChange({
                ...(model ? { model: model.id } : {}),
                ...(keepEffort ? { effort } : {}),
                ...(keepSpeed ? { speed } : {}),
              });
            }}
          />
        </div>
        <div className="min-w-0">
          <Label htmlFor={`${fieldId}-effort`} className={fieldLabelClass}>
            Default effort
          </Label>
          <OptionSelect
            id={`${fieldId}-effort`}
            value={
              saved.effort && efforts.includes(saved.effort) ? saved.effort : ""
            }
            options={[
              { value: "", label: "Automatic" },
              ...efforts.map((level) => ({
                value: level,
                label: formatEffort(level),
              })),
            ]}
            onValueChange={(value) => {
              const { effort: _previous, ...rest } = saved;
              onChange(value ? { ...rest, effort: value } : rest);
            }}
          />
        </div>
        {speeds.length > 0 && (
          <div className="min-w-0">
            <Label htmlFor={`${fieldId}-speed`} className={fieldLabelClass}>
              Default speed
            </Label>
            <SpeedControl
              id={`${fieldId}-speed`}
              provider={id}
              speeds={speeds}
              value={saved.speed ?? "default"}
              onChange={(next) => {
                const { speed: _previous, ...rest } = saved;
                onChange(next === "default" ? rest : { ...rest, speed: next });
              }}
            />
          </div>
        )}
      </div>
      {id === "claude-code" && <AutoContinueField id={`${fieldId}-auto`} />}
      <ProviderUsageSection provider={id} canRefresh={canConnect} />
    </li>
  );
}

export function ProviderSettings({ pi, active }: { pi: Pi; active: boolean }) {
  const { state, startProviderSetup, listProviders } = pi;
  const { modelSettings, modelSettingsError } = state;
  const [catalog, setCatalog] = useState<ProviderEntry[]>([]);
  const [defaults, setDefaults] = useState(readProviderDefaults);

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
  }, [catalogReady, modelSettings?.models.length, listProviders]);
  // Opening Providers reads every plan's usage again; a busy engine keeps the last readings.
  useEffect(() => {
    if (catalogReady) refreshProviderUsage().catch(() => null);
  }, [catalogReady]);

  const models = modelSettings?.models ?? [];
  const nameOf = (id: string) =>
    catalog.find((entry) => entry.id === id)?.name ?? id;
  const connected = [...new Set(models.map((model) => model.provider))].sort(
    (a, b) => nameOf(a).localeCompare(nameOf(b)),
  );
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
        <Button
          disabled={!canConnect}
          onClick={() => void pi.connectProvider()}
        >
          <Plug aria-hidden="true" /> Connect provider
        </Button>
      </div>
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
              canConnect={canConnect && canUseSession(state)}
              onConnect={() => void pi.connectProvider(id)}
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
