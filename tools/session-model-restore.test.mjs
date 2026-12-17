import assert from "node:assert/strict";
import { test } from "node:test";
import replayExtension from "../src-tauri/src/session-replay.js";

const models = {
  "claude/opus": { provider: "claude", id: "opus" },
  "openai/astra": { provider: "openai", id: "astra" },
  "armetiq/review": { provider: "armetiq", id: "review", api: "pi-virtual" },
};

async function reopen(branch, current) {
  let start;
  let model = models[current];
  replayExtension({
    on: (name, handler) => {
      if (name === "session_start") start = handler;
    },
    registerCommand() {},
    setModel: async (next) => {
      model = next;
      return true;
    },
    getThinkingLevel: () => "medium",
    setThinkingLevel() {},
  });
  await start(
    { reason: "resume" },
    {
      model,
      sessionManager: { getBranch: () => branch },
      modelRegistry: { find: (provider, id) => models[`${provider}/${id}`] },
    },
  );
  return `${model.provider}/${model.id}`;
}

const pick = (provider, modelId) => ({ type: "model_change", provider, modelId });
const send = { type: "message", message: { role: "user" } };
const reply = (provider, model) => ({
  type: "message",
  message: { role: "assistant", provider, model },
});

test("a reopened chat drops an unsent pick and uses its last sent model", async () => {
  const sent = [pick("claude", "opus"), send, reply("claude", "opus")];
  assert.equal(await reopen([...sent, pick("openai", "astra")], "openai/astra"), "claude/opus");
  const agent = [pick("armetiq", "review"), send, reply("claude", "opus")];
  assert.equal(await reopen([...agent, pick("openai", "astra")], "openai/astra"), "armetiq/review");
  assert.equal(await reopen([pick("openai", "astra")], "claude/opus"), "openai/astra");
});
