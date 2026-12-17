import { useEffect, useRef } from "react";
import { canCompose, canUseSession } from "../engine/pi-workspace-state";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import { needsCompaction, type Selection } from "../models/handoff";
import { ModelControls } from "./model-controls";

export function ModelHandoff({
  pi,
  nameOf,
}: {
  pi: ReturnType<typeof usePiWorkspace>;
  nameOf: (provider: string) => string;
}) {
  const { state, loadModelSettings } = pi;
  const { modelSettings, operation, autoCompaction, session } = state;
  const afterCompact = useRef<{
    sessionId: string;
    selection: Selection;
  } | null>(null);
  const disabled = !canUseSession(state);

  // The compact command acknowledges dispatch before the terminal response releases the composer.
  useEffect(() => {
    if (!afterCompact.current || operation === "summarize") return;
    const { sessionId, selection } = afterCompact.current;
    afterCompact.current = null;
    if (
      autoCompaction === "finished" &&
      !state.error &&
      !disabled &&
      session?.connected &&
      session.id === sessionId
    )
      void loadModelSettings(selection);
  }, [
    autoCompaction,
    operation,
    state.error,
    disabled,
    session,
    loadModelSettings,
  ]);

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
          afterCompact.current = { sessionId: session.id, selection: change };
          void pi.summarize();
          return;
        }
        void loadModelSettings(change);
      }}
    />
  );
}
