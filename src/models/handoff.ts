import type {
  ModelSettings,
  ModelSettingsChange,
} from "../engine/pi-workspace-state";

export type Selection = Extract<
  ModelSettingsChange,
  { kind: "model" | "agent" }
>;

// Pi's default compaction reserve. A previous model's count is an estimate, not a hard limit.
const reserve = 16_384;

export function needsCompaction(
  settings: ModelSettings,
  selection: Selection,
  tokens: number | null,
) {
  const target =
    selection.kind === "model"
      ? selection
      : settings.agents.find((agent) => agent.id === selection.id)
          ?.orchestrator;
  if (!target || tokens === null) return false;
  if (
    target.provider === settings.active?.provider &&
    target.id === settings.active.id
  )
    return false;
  const model = settings.models.find(
    ({ provider, id }) => provider === target.provider && id === target.id,
  );
  const limit = model?.contextLimit ?? model?.contextWindow;
  if (!limit || limit <= 0) return false;
  return tokens >= limit || (limit > reserve && tokens >= limit - reserve);
}
