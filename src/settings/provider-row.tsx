import { useId, useState } from "react";
import { OptionSelect } from "@/components/option-select";
import { ExtendingText } from "@/components/ui/extending-text";
import { Label } from "@/components/ui/label";
import { Button } from "../components/ui/button";
import {
  effortOrder,
  formatEffort,
  type ModelSettings,
  type ProviderEntry,
} from "../engine/pi-workspace-state";
import { applicableModelDefaults } from "../models/model-choice";
import type { ProviderDefault } from "./provider-defaults";
import { ProviderUsageSection } from "./provider-usage-section";
import { SpeedControl } from "./speed-control";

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

export function ProviderRow({
  id,
  processId,
  entry,
  models,
  saved,
  canConnect,
  onConnect,
  onDisconnect,
  onChange,
}: {
  id: string;
  processId: string | undefined;
  entry: ProviderEntry | undefined;
  models: ModelSettings["models"];
  saved: ProviderDefault;
  canConnect: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onChange: (value: ProviderDefault) => void;
}) {
  const name = entry?.name ?? id;
  const fieldId = useId();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const origin =
    entry?.origin === "managed"
      ? "Credential saved in ARMETIQ"
      : entry?.origin === "pi"
        ? "Credential from existing Pi configuration"
        : entry?.origin === "external"
          ? "External setup (environment, provider app, or model configuration)"
          : "Credential source unavailable";
  const selected = models.find((model) => model.id === saved.model);
  const providerEfforts = [
    ...new Set(models.flatMap((model) => model.efforts)),
  ];
  const efforts = selected?.efforts ?? [
    ...effortOrder.filter((level) => providerEfforts.includes(level)),
    ...providerEfforts.filter((level) => !effortOrder.includes(level)),
  ];
  // Automatic offers every tier the provider reports; only supported tiers are applied.
  const speeds = selected?.speeds ?? [
    ...new Set(models.flatMap((model) => model.speeds)),
  ];
  return (
    <li className="p-4">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">
            <ExtendingText>{name}</ExtendingText>
          </h3>
          {entry?.loginExpiresAt && <SignInExpiry at={entry.loginExpiresAt} />}
          <p className="text-xs text-muted-foreground">{origin}</p>
          {!models.length && (
            <p className="text-xs text-muted-foreground">
              No usable models reported.
            </p>
          )}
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
        {entry?.origin === "managed" && !confirmDisconnect && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!canConnect}
            aria-label={`Disconnect ${name}`}
            onClick={() => setConfirmDisconnect(true)}
          >
            Disconnect
          </Button>
        )}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_8rem]">
        <div className="min-w-0">
          <Label htmlFor={`${fieldId}-model`} className={fieldLabelClass}>
            Default model
          </Label>
          {saved.model && !selected && (
            <p className="mb-1 text-xs text-muted-foreground">
              {saved.model} is unavailable. New sessions choose an available
              model automatically.
            </p>
          )}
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
              const { effort, speed } = model
                ? applicableModelDefaults(model, saved)
                : { effort: saved.effort, speed: undefined };
              onChange({
                ...(model ? { model: model.id } : {}),
                ...(effort ? { effort } : {}),
                ...(speed ? { speed } : {}),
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
      {confirmDisconnect && (
        <div className="space-y-2 border-t border-border pt-3 text-sm">
          <p>
            Remove the ARMETIQ credential for {name}? Existing Pi configuration
            and environment credentials can still connect.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!canConnect}
              onClick={() => {
                setConfirmDisconnect(false);
                onDisconnect();
              }}
            >
              Remove managed credential
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmDisconnect(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {Object.keys(saved).length > 0 && (
        <Button size="sm" variant="ghost" onClick={() => onChange({})}>
          Reset {name} defaults
        </Button>
      )}
      <ProviderUsageSection
        processId={processId}
        provider={id}
        canRefresh={canConnect}
      />
    </li>
  );
}
