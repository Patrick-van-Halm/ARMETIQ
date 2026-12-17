import type {
  ModelSettings,
  ModelSettingsChange,
} from "../engine/pi-workspace-state";
import type { ProviderDefault } from "../settings/provider-defaults";

export type ModelRef = { provider: string; id: string };
type Selection = Extract<ModelSettingsChange, { kind: "model" | "agent" }>;
type ModelOption = ModelSettings["models"][number];

/** Saved effort is provider-wide; premium speed is scoped to the saved model, if set. */
export function applicableModelDefaults(
  target: Pick<ModelOption, "id" | "efforts" | "speeds">,
  saved: ProviderDefault | undefined,
) {
  const { model, effort, speed } = saved ?? {};
  return {
    effort: effort && target.efforts.includes(effort) ? effort : undefined,
    speed:
      speed && (!model || model === target.id) && target.speeds.includes(speed)
        ? speed
        : undefined,
  };
}

/** The composer's current model or agent, as a change that restores it. */
export function sentSelection(
  settings: ModelSettings | null,
): Selection | null {
  if (settings?.activeAgentId)
    return { kind: "agent", id: settings.activeAgentId };
  if (!settings?.active) return null;
  const { provider, id } = settings.active;
  return {
    kind: "model",
    provider,
    id,
    effort: settings.effort || undefined,
    speed: settings.speed,
  };
}

/** Whether the composer still shows the model or agent of the last sent message. */
export function showsSelection(
  settings: ModelSettings | null,
  sent: Selection,
) {
  const shown = sentSelection(settings);
  if (!shown || shown.kind !== sent.kind) return false;
  if (shown.kind === "agent") return shown.id === sent.id;
  return (
    sent.kind === "model" &&
    shown.provider === sent.provider &&
    shown.id === sent.id &&
    (shown.effort ?? "") === (sent.effort ?? "") &&
    (shown.speed ?? "default") === (sent.speed ?? "default")
  );
}

const maxHistory = 12;

export const same = (a: ModelRef, b: ModelRef) =>
  a.provider === b.provider && a.id === b.id;

export function modelFallbackWarning(
  missing: ModelRef | null | undefined,
  target: ModelRef & { name: string },
): string | undefined {
  if (!missing || same(missing, target)) return;
  const previous =
    missing.id === target.id ? `${missing.provider}/${missing.id}` : missing.id;
  return `${previous} is unavailable. ARMETIQ is using ${target.name} instead.`;
}

export function readRef(value: unknown): ModelRef | null {
  if (!value || typeof value !== "object") return null;
  const provider: unknown = "provider" in value ? value.provider : undefined;
  const id: unknown = "id" in value ? value.id : undefined;
  return typeof provider === "string" && typeof id === "string"
    ? { provider, id }
    : null;
}

export function addToHistory(history: ModelRef[], model: ModelRef) {
  const { provider, id } = model;
  return [
    { provider, id },
    ...history.filter((item) => !same(item, model)),
  ].slice(0, maxHistory);
}

/**
 * The newest history model still available wins. A provider default and then
 * Pi's or the first model are used only when no history model is available.
 */
export function chooseModel<T extends ModelRef & { name: string }>({
  history,
  models,
  active,
  defaultModel,
}: {
  history: ModelRef[];
  models: T[];
  active: ModelRef | null;
  defaultModel?: (provider: string) => string | undefined;
}) {
  const available = (model: ModelRef) =>
    models.find((item) => same(item, model));
  const recent = history.find((model) => available(model));
  const activeModel = active ? available(active) : undefined;
  const fallbackProvider = activeModel?.provider ?? models[0]?.provider;
  const savedId = fallbackProvider && defaultModel?.(fallbackProvider);
  const saved =
    savedId && !recent
      ? available({ provider: fallbackProvider, id: savedId })
      : undefined;
  const target = recent
    ? available(recent)
    : (saved ?? activeModel ?? models[0]);
  const reason = recent
    ? recent === history[0]
      ? "Most recently used model"
      : "Earlier model from your history"
    : saved
      ? "Saved provider default"
      : activeModel
        ? "Model already selected by the Pi engine"
        : "First available model";
  const missing = history[0] && !available(history[0]) ? history[0] : null;
  return { target, reason, missing };
}
