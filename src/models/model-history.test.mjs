import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addToHistory,
  applicableModelDefaults,
  chooseModel,
  modelFallbackWarning,
} from "./model-choice.ts";

const gpt = { provider: "openai", id: "sol", name: "Sol" };
const astra = { provider: "openai", id: "astra", name: "Astra" };
const opus = { provider: "claude", id: "opus", name: "Opus" };

test("provider defaults don't carry premium speed to a different explicit model", () => {
  const target = { ...astra, efforts: ["high"], speeds: ["fast"] };
  const automatic = { effort: "high", speed: "fast" };
  assert.deepEqual(applicableModelDefaults(target, automatic), automatic);
  assert.deepEqual(
    applicableModelDefaults(target, { ...automatic, model: target.id }),
    automatic,
  );
  assert.deepEqual(
    applicableModelDefaults(target, { ...automatic, model: gpt.id }),
    { effort: "high", speed: undefined },
  );
  assert.deepEqual(
    applicableModelDefaults(target, { effort: "max", speed: "ultrafast" }),
    { effort: undefined, speed: undefined },
  );
});

test("a fallback to the same model ID on another provider still warns", () => {
  const replacement = { ...gpt, provider: "proxy", name: "Proxy Sol" };
  const { missing, target } = chooseModel({
    history: [gpt],
    models: [replacement],
    active: null,
  });
  assert.equal(
    modelFallbackWarning(missing, target),
    "openai/sol is unavailable. ARMETIQ is using Proxy Sol instead.",
  );
  assert.equal(modelFallbackWarning(replacement, target), undefined);
});

test("the newest composer model leads, without duplicates", () => {
  let history = addToHistory([], opus);
  history = addToHistory(history, astra);
  history = addToHistory(history, opus);
  assert.deepEqual(history, [
    { provider: "claude", id: "opus" },
    { provider: "openai", id: "astra" },
  ]);
});

test("an unavailable model falls back through history before defaults", () => {
  const history = [opus, astra];
  const defaultModel = () => "sol";
  const choice = chooseModel({
    history,
    models: [gpt, astra],
    active: gpt,
    defaultModel,
  });
  assert.equal(choice.target, astra);
  assert.equal(choice.missing, opus);
  assert.equal(
    chooseModel({
      history: [opus],
      models: [gpt, astra],
      active: astra,
      defaultModel,
    }).target,
    gpt,
  );
  assert.equal(
    chooseModel({ history: [], models: [gpt, astra], active: astra }).target,
    astra,
  );
});
