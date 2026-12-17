import assert from "node:assert/strict";
import { test } from "node:test";
import registerSpeed from "../src-tauri/src/model-speed.js";

test("the speed probe distinguishes an unavailable catalog from a verified empty one", async (t) => {
  const previous = process.env.ARMETIQ_SPEED_FILE;
  process.env.ARMETIQ_SPEED_FILE = import.meta.filename;
  t.after(() => {
    if (previous === undefined) delete process.env.ARMETIQ_SPEED_FILE;
    else process.env.ARMETIQ_SPEED_FILE = previous;
  });
  let probe;
  registerSpeed({ registerCommand(_, { handler }) { probe = handler; }, on() {} });
  const model = { provider: "openai-codex", api: "openai-codex-responses", id: "gpt-6.2-sol", baseUrl: "https://chatgpt.com/backend-api" };
  const id = "armetiq-settings-00000000-0000-0000-0000-000000000000";
  const replies = [];
  const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url");
  const ctx = {
    modelRegistry: {
      getAvailable: () => [model],
      getApiKeyAndHeaders: () => ({ ok: true, apiKey: `fixture.${claims}.offline` }),
    },
    ui: { notify: (message) => replies.push(message) },
  };
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  await probe(id, ctx);
  fetch.mock.mockImplementation(async () => Response.json({ models: [] }));
  await probe(id, ctx);
  assert.deepEqual(replies, [`armetiq-ultrafast:${id}:null`, `armetiq-ultrafast:${id}:[]`]);
});
