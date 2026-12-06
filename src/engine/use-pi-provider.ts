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
        return;
      let { modelSettings } = state;
      if (change && !modelSettings) return;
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
        if (!change) {
          const { active, models } = modelSettings;
          const activeAvailable = models.some(
            ({ provider, id }) =>
              provider === active?.provider && id === active.id,
          );
          const useDefaults = !session.resumed && !state.items.length;
          const preferred =
            !activeAvailable ||
            (useDefaults && active?.provider !== lastProvider)
              ? models.find((model) => model.provider === lastProvider)
              : undefined;
          const next = preferred ?? (!activeAvailable ? models[0] : undefined);
          const current = activeAvailable ? active : null;
          const targetProvider = next?.provider ?? current?.provider;
          const saved =
            targetProvider && useDefaults
              ? readProviderDefaults()[targetProvider]
              : undefined;
          const target =
            models.find(
              (model) =>
                model.provider === targetProvider && model.id === saved?.model,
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
        }
        const { active } = modelSettings;
        if (
          active &&
          (change?.kind === "model" || !lastProvider) &&
          modelSettings.models.some(
            ({ provider, id }) =>
              provider === active.provider && id === active.id,
          )
        ) {
          desktopPreferences.write(lastProviderKey, active.provider);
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
