import { canCompose, canUseSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { needsCompaction } from "../models/handoff";
import { ModelControls } from "./model-controls";

export function ModelHandoff({
  pi,
  nameOf,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  nameOf: (provider: string) => string;
}) {
  const { state, loadModelSettings } = pi;
  const { modelSettings, session } = state;
  const disabled = !canUseSession(state);

  return (
    <ModelControls
      settings={modelSettings}
      disabled={disabled}
      nameOf={nameOf}
      onChange={(change) => {
        if (
          session &&
          modelSettings &&
          state.items.length &&
          (change.kind === "model" || change.kind === "agent") &&
          needsCompaction(modelSettings, change, state.contextTokens)
        ) {
          if (!canCompose(state) || state.steeringId) return;
          void pi.summarize(change);
          return;
        }
        void loadModelSettings(change);
      }}
    />
  );
}
