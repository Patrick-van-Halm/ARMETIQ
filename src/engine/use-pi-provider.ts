import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef } from "react";
import {
  applicableModelDefaults,
  chooseModel,
  modelFallbackWarning,
  same,
  showsSelection,
} from "../models/model-choice";
import { readModelHistory, recordModel } from "../models/model-history";
import {
  afterModelRefresh,
  queueProviderRead,
  setModelRefresher,
} from "../models/model-refresh";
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

export function usePiProvider(
  state: Model,
  readState: () => Model,
  update: (reduce: (state: Model) => Model) => void,
) {
  const loadModelSettings = useCallback(
    async (change?: ModelSettingsChange) => {
      const origin = readState().session;
      await afterModelRefresh();
      const state = readState();
      const { session } = state;
      if (change && session !== origin) return false;
      if (!session?.connected || !session.ready || !canUseSession(state))
        return false;
      let { modelSettings } = state;
      if (change && !modelSettings) return false;
      update((s) => ({
        ...s,
        operation: "settings",
        afterCompact: change === s.afterCompact ? null : s.afterCompact,
        modelSettingsError: null,
      }));
      let modelSettingsError: string | null = null;
      try {
        modelSettings = await invoke<ModelSettings>(
          "model_settings",
          change ? { change } : undefined,
        );
        const history = readModelHistory();
        // A session without messages has no model choice of its own yet.
        const useDefaults =
          !change && !state.modelSettings && !state.items.length;
        const wanted = useDefaults ? history[0] : modelSettings.active;
        if (
          !change &&
          !modelSettings.activeAgentId &&
          wanted &&
          !modelSettings.models.some((model) => same(model, wanted))
        ) {
          // Wait for providers that are still loading sign-ins, then check again.
          await invoke("provider_settings_action", { action: "refresh" }).catch(
            () => undefined,
          );
          modelSettings = await invoke<ModelSettings>("model_settings");
        }
        if (!change && !modelSettings.activeAgentId) {
          const { active, models } = modelSettings;
          const activeModel = models.find(
            (model) => active && same(model, active),
          );
          const defaults = readProviderDefaults();
          const choice =
            useDefaults || !activeModel
              ? chooseModel({
                  history,
                  models,
                  active,
                  defaultModel: (provider) => defaults[provider]?.model,
                })
              : null;
          const target = choice?.target ?? activeModel;
          if (target) {
            const { provider, id } = target;
            const { effort, speed } = applicableModelDefaults(
              target,
              useDefaults ? defaults[provider] : undefined,
            );
            if (
              !activeModel ||
              !same(activeModel, target) ||
              (effort && effort !== modelSettings.effort) ||
              (useDefaults && (speed ?? "default") !== modelSettings.speed)
            ) {
              modelSettings = await invoke<ModelSettings>("model_settings", {
                change: { kind: "model", provider, id, effort, speed },
              });
            }
            const warning = modelFallbackWarning(
              (active && !activeModel ? active : null) ?? choice?.missing,
              target,
            );
            modelSettings.choiceExplanation =
              choice?.reason ?? "Model already selected by the Pi engine";
            if (warning) modelSettings.fallbackWarning = warning;
            else if (
              !useDefaults &&
              state.modelSettings?.fallbackWarning &&
              activeModel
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

  // All chats share one composer: whatever model it shows becomes the newest
  // history entry. Fallbacks, agents and loading states are not choices.
  const { session, modelSettings, modelSettingsError } = state;
  const shown =
    session?.connected &&
    session.ready &&
    !session.setup &&
    !modelSettingsError &&
    modelSettings?.active &&
    !modelSettings.activeAgentId &&
    !modelSettings.fallbackWarning &&
    modelSettings.models.some(
      ({ provider, id }) =>
        provider === modelSettings.active?.provider &&
        id === modelSettings.active.id,
    )
      ? modelSettings.active
      : null;
  const shownProvider = shown?.provider;
  const shownId = shown?.id;
  useEffect(() => {
    if (shownProvider && shownId)
      recordModel({ provider: shownProvider, id: shownId });
  }, [shownProvider, shownId]);

  // Returning to a cached chat undoes a pick that was never sent: the chat
  // keeps the model of its last sent message. Reopened chats are restored by
  // the Pi engine (session-replay.js).
  const returnedTo = useRef<string | null>(null);
  const processId = session?.processId ?? null;
  const loaded = Boolean(modelSettings);
  useEffect(() => {
    if (!loaded || returnedTo.current === processId) return;
    returnedTo.current = processId;
    const s = readState();
    if (
      !s.afterCompact &&
      s.sentModel &&
      canUseSession(s) &&
      !showsSelection(s.modelSettings, s.sentModel)
    )
      void loadModelSettings(s.sentModel);
  }, [processId, loaded, readState, loadModelSettings]);

  // A background compaction must apply its selection only when that chat is active.
  const pendingSelection = canUseSession(state) ? state.afterCompact : null;
  useEffect(() => {
    if (pendingSelection) void loadModelSettings(pendingSelection);
  }, [pendingSelection, loadModelSettings]);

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

  // Opening a model picker reloads every provider's models in the background.
  // The choice stays unless the Pi engine changed it; unsaved edits are local.
  const refreshModels = useCallback(() => {
    const state = readState();
    // A busy session keeps its list; the next open tries again.
    if (!state.modelSettings || !canConnectProvider(state)) return null;
    const { session, modelSettings: started } = state;
    return invoke("provider_settings_action", { action: "refresh" })
      .then(() => invoke<ModelSettings>("model_settings"))
      .then((loaded) => {
        const s = readState();
        // Another load or an explicit choice wrote settings meanwhile; it wins.
        if (s.session !== session || s.modelSettings !== started) return;
        // Keep local selection notes only if the engine kept the same choice.
        const kept =
          loaded.activeAgentId === started.activeAgentId &&
          loaded.active?.provider === started.active?.provider &&
          loaded.active?.id === started.active?.id;
        const notes = kept && {
          ...(started.choiceExplanation && {
            choiceExplanation: started.choiceExplanation,
          }),
          ...(started.fallbackWarning && {
            fallbackWarning: started.fallbackWarning,
          }),
        };
        update((s) =>
          s.session === session && s.modelSettings === started
            ? {
                ...s,
                modelSettings: { ...loaded, ...notes },
                providerAvailable: loaded.models.length > 0,
              }
            : s,
        );
        const { active, activeAgentId, models } = loaded;
        // A removed model falls back the same way as when settings first load.
        if (
          !activeAgentId &&
          !models.some(
            ({ provider, id }) =>
              provider === active?.provider && id === active.id,
          )
        )
          void loadModelSettings();
      });
  }, [readState, update, loadModelSettings]);
  useEffect(() => setModelRefresher(refreshModels), [refreshModels]);

  const listProviders = useCallback(
    () => queueProviderRead(() => invoke<ProviderEntry[]>("provider_catalog")),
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
      await afterModelRefresh();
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
