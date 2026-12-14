import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect } from "react";
import { desktopPreferences } from "../settings/desktop-preferences";
import { readProviderDefaults } from "../settings/provider-defaults";
import { errorText } from "./pi-events";
import { finishProviderAuth } from "./pi-session-events";
import {
  canConnectProvider,
  canUseSession,
  type Model,
  type ModelSettings,
  type ModelSettingsChange,
  type ProviderAuthStep,
  type ProviderEntry,
} from "./pi-workspace-state";

const lastProviderKey = "armetiq:last-provider";
const lastModelKey = "armetiq:last-model";

function readLastModel(): { provider: string; id: string } | null {
  let stored: unknown;
  try {
    stored = JSON.parse(desktopPreferences.read(lastModelKey) ?? "null");
  } catch {
    return null;
  }
  if (!stored || typeof stored !== "object") return null;
  const provider: unknown = "provider" in stored ? stored.provider : undefined;
  const id: unknown = "id" in stored ? stored.id : undefined;
  return typeof provider === "string" && typeof id === "string"
    ? { provider, id }
    : null;
}

export function usePiProvider(
  state: Model,
  readState: () => Model,
  update: (reduce: (state: Model) => Model) => void,
) {
  const loadModelSettings = useCallback(
    async (change?: ModelSettingsChange) => {
      const state = readState();
      const { session } = state;
      if (!session?.connected || !session.ready || !canUseSession(state))
        return false;
      let { modelSettings } = state;
      if (change && !modelSettings) return false;
      update((s) => ({
        ...s,
        operation: "settings",
        modelSettingsError: null,
      }));
      let modelSettingsError: string | null = null;
      try {
        modelSettings = await invoke<ModelSettings>(
          "model_settings",
          change ? { change } : undefined,
        );
        const lastProvider = desktopPreferences.read(lastProviderKey);
        const lastModel = readLastModel();
        if (!change && !modelSettings.activeAgentId) {
          const { active, models } = modelSettings;
          const activeAvailable = models.some(
            ({ provider, id }) =>
              provider === active?.provider && id === active.id,
          );
          // A session without messages has no model choice of its own yet.
          const useDefaults = !state.items.length;
          // The last picked model decides the provider while it is still available.
          const lastUsedProvider = models.some(
            ({ provider, id }) =>
              provider === lastModel?.provider && id === lastModel.id,
          )
            ? lastModel?.provider
            : lastProvider;
          const preferred =
            !activeAvailable ||
            (useDefaults && active?.provider !== lastUsedProvider)
              ? models.find((model) => model.provider === lastUsedProvider)
              : undefined;
          const next = preferred ?? (!activeAvailable ? models[0] : undefined);
          const current = activeAvailable ? active : null;
          const targetProvider = next?.provider ?? current?.provider;
          const saved =
            targetProvider && useDefaults
              ? readProviderDefaults()[targetProvider]
              : undefined;
          // An explicit provider default wins; otherwise reuse the last picked model.
          const remembered =
            useDefaults || next
              ? (saved?.model ??
                (lastModel && lastModel.provider === targetProvider
                  ? lastModel.id
                  : undefined))
              : saved?.model;
          const target =
            models.find(
              (model) =>
                model.provider === targetProvider && model.id === remembered,
            ) ??
            next ??
            current;
          const effort = saved?.effort;
          const speed = saved?.speed;
          if (
            target &&
            (next ||
              target.provider !== active?.provider ||
              target.id !== active.id ||
              (effort && effort !== modelSettings.effort) ||
              (useDefaults && (speed ?? "default") !== modelSettings.speed))
          ) {
            const { provider, id } = target;
            modelSettings = await invoke<ModelSettings>("model_settings", {
              change: { kind: "model", provider, id, effort, speed },
            });
          }
          if (target) {
            const missing =
              (active && !activeAvailable ? active.id : null) ??
              (remembered &&
              !models.some(
                ({ provider, id }) =>
                  provider === targetProvider && id === remembered,
              )
                ? remembered
                : null);
            modelSettings.choiceExplanation =
              target.id === saved?.model
                ? "Saved provider default"
                : target.id === remembered
                  ? "Most recently chosen model"
                  : next
                    ? "First available model"
                    : "Model already selected by the Pi engine";
            if (missing && missing !== target.id)
              modelSettings.fallbackWarning = `${missing} is unavailable. ARMETIQ is using ${models.find(({ provider, id }) => provider === target.provider && id === target.id)?.name ?? target.id} instead.`;
            else if (
              !useDefaults &&
              state.modelSettings?.fallbackWarning &&
              activeAvailable
            )
              modelSettings.fallbackWarning =
                state.modelSettings.fallbackWarning;
          }
        } else if (
          change &&
          change.kind !== "model" &&
          change.kind !== "agent" &&
          state.modelSettings?.choiceExplanation
        ) {
          modelSettings.choiceExplanation =
            state.modelSettings.choiceExplanation;
          if (state.modelSettings.fallbackWarning)
            modelSettings.fallbackWarning = state.modelSettings.fallbackWarning;
        }
        const { active } = modelSettings;
        if (
          active &&
          !modelSettings.activeAgentId &&
          (change?.kind === "model" || !lastProvider) &&
          modelSettings.models.some(
            ({ provider, id }) =>
              provider === active.provider && id === active.id,
          )
        ) {
          desktopPreferences.write(lastProviderKey, active.provider);
        }
        if (
          active &&
          !modelSettings.activeAgentId &&
          (change?.kind === "model" || !lastModel)
        ) {
          desktopPreferences.write(
            lastModelKey,
            JSON.stringify({ provider: active.provider, id: active.id }),
          );
        }
      } catch (error) {
        modelSettingsError = `${change ? "Could not change" : "Could not load"} model settings: ${errorText(error, "No model settings were returned.")}`;
        const s = readState();
        if (change && s.session === session && !s.run && !s.dialogs.length) {
          // Pi may have applied part of the change before reporting an error.
          try {
            modelSettings = await invoke<ModelSettings>("model_settings");
          } catch (reloadError) {
            modelSettingsError += ` Could not reload settings: ${errorText(reloadError, "Try reloading model settings.")}`;
          }
        }
      } finally {
        update((s) =>
          s.session === session
            ? {
                ...s,
                operation: null,
                modelSettings,
                modelSettingsError,
                providerAvailable: modelSettings
                  ? modelSettings.models.length > 0
                  : s.providerAvailable,
              }
            : { ...s, operation: null },
        );
      }
      return !modelSettingsError && readState().session === session;
    },
    [readState, update],
  );

  const needsModelSettings = Boolean(
    state.session?.connected &&
      state.session.ready &&
      canUseSession(state) &&
      !state.modelSettings &&
      !state.modelSettingsError,
  );
  useEffect(() => {
    if (needsModelSettings) void loadModelSettings();
  }, [needsModelSettings, loadModelSettings]);

  const listProviders = useCallback(
    () => invoke<ProviderEntry[]>("provider_catalog"),
    [],
  );

  async function connectProvider(provider?: string) {
    if (!canConnectProvider(readState())) return;
    const attempt = Symbol();
    update((s) => ({
      ...s,
      providerAuth: { attempt, starting: true, message: "Loading providers…" },
      notice: null,
    }));
    try {
      await invoke("connect_provider", { provider });
      update((s) =>
        s.providerAuth?.attempt === attempt
          ? { ...s, providerAuth: { ...s.providerAuth, starting: false } }
          : s,
      );
    } catch (error) {
      update((s) =>
        s.providerAuth?.attempt === attempt
          ? {
              ...s,
              ...finishProviderAuth(
                s,
                `Could not connect provider: ${errorText(error, "Try signing in again.")}`,
                true,
              ),
            }
          : s,
      );
    }
  }

  async function cancelProviderAuth() {
    const auth = readState().providerAuth;
    if (!auth || auth.starting || auth.cancelling) return;
    update((s) => ({
      ...s,
      providerAuth: { ...auth, cancelling: true, error: undefined },
    }));
    try {
      await invoke("cancel_provider_auth");
    } catch (error) {
      update((s) =>
        s.providerAuth?.attempt === auth.attempt
          ? {
              ...s,
              providerAuth: {
                ...s.providerAuth,
                cancelling: false,
                error: `Could not cancel sign-in: ${errorText(error, "Try cancelling again.")}`,
              },
            }
          : s,
      );
    }
  }

  async function goBackProviderAuth(stage: ProviderAuthStep["stage"]) {
    const auth = readState().providerAuth;
    if (!auth || auth.starting || auth.cancelling || auth.goingBack) return;
    update((s) => ({
      ...s,
      providerAuth: { ...auth, goingBack: true, error: undefined },
    }));
    try {
      await invoke("back_provider_auth", { stage });
    } catch (error) {
      update((s) =>
        s.providerAuth?.attempt === auth.attempt
          ? {
              ...s,
              providerAuth: {
                ...s.providerAuth,
                goingBack: false,
                error: `Could not go back: ${errorText(error, "Try again or cancel sign-in.")}`,
              },
            }
          : s,
      );
    }
  }

  async function openProviderAuthUrl() {
    const auth = readState().providerAuth;
    if (!auth?.url || auth.cancelling) return;
    const { attempt, url } = auth;
    update((s) => ({ ...s, providerAuth: { ...auth, error: undefined } }));
    try {
      await invoke("open_provider_auth_url", { url });
    } catch (error) {
      update((s) =>
        s.providerAuth?.attempt === attempt &&
        s.providerAuth.url === url &&
        !s.providerAuth.cancelling
          ? {
              ...s,
              providerAuth: {
                ...s.providerAuth,
                error: `Could not open browser: ${errorText(error, "Try opening the link again.")}`,
              },
            }
          : s,
      );
    }
  }

  return {
    loadModelSettings,
    listProviders,
    connectProvider,
    cancelProviderAuth,
    goBackProviderAuth,
    openProviderAuthUrl,
  };
}
