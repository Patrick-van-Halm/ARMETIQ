import { desktopPreferences } from "./desktop-preferences";

const defaultsKey = "armetiq:provider-defaults";

export type ProviderDefault = {
  model?: string;
  effort?: string;
  speed?: string;
};
export type ProviderDefaults = Record<string, ProviderDefault>;

export function readProviderDefaults(): ProviderDefaults {
  let stored: unknown;
  try {
    stored = JSON.parse(desktopPreferences.read(defaultsKey) ?? "{}");
  } catch {
    return {};
  }
  if (!stored || typeof stored !== "object") return {};
  const defaults: ProviderDefaults = {};
  for (const [provider, value] of Object.entries(stored)) {
    if (!value || typeof value !== "object") continue;
    const model: unknown = "model" in value ? value.model : undefined;
    const effort: unknown = "effort" in value ? value.effort : undefined;
    const speed: unknown = "speed" in value ? value.speed : undefined;
    defaults[provider] = {
      ...(typeof model === "string" ? { model } : {}),
      ...(typeof effort === "string" ? { effort } : {}),
      ...(typeof speed === "string" ? { speed } : {}),
    };
  }
  return defaults;
}

export function writeProviderDefault(
  provider: string,
  value: ProviderDefault,
): ProviderDefaults {
  const defaults = { ...readProviderDefaults(), [provider]: value };
  desktopPreferences.write(defaultsKey, JSON.stringify(defaults));
  return defaults;
}
