import { desktopPreferences } from "../settings/desktop-preferences";
import { addToHistory, type ModelRef, readRef, same } from "./model-choice";

const historyKey = "armetiq:model-history";
// Older builds kept one model; it seeds the history once.
const legacyKey = "armetiq:last-model";

function parse(key: string): unknown {
  try {
    return JSON.parse(desktopPreferences.read(key) ?? "null");
  } catch {
    return null;
  }
}

/** Models the composer showed, newest first. */
export function readModelHistory(): ModelRef[] {
  const stored = parse(historyKey);
  if (Array.isArray(stored))
    return stored.flatMap((item) => readRef(item) ?? []);
  const legacy = readRef(parse(legacyKey));
  return legacy ? [legacy] : [];
}

/** Records the model the composer shows; fallbacks are never recorded. */
export function recordModel(model: ModelRef) {
  const history = readModelHistory();
  if (history[0] && same(history[0], model)) return;
  desktopPreferences.write(
    historyKey,
    JSON.stringify(addToHistory(history, model)),
  );
}
