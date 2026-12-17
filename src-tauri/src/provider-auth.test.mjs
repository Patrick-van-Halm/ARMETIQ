import assert from "node:assert/strict";
import { test } from "node:test";
import registerProviderAuth from "./provider-auth.js";

test("a delayed provider refresh keeps its own ID after a provider list replies", async (t) => {
  const previous = process.env.ARMETIQ_VAULT_EXE;
  process.env.ARMETIQ_VAULT_EXE = "unused-test-vault";
  t.after(() => {
    if (previous === undefined) delete process.env.ARMETIQ_VAULT_EXE;
    else process.env.ARMETIQ_VAULT_EXE = previous;
  });

  const commands = new Map();
  registerProviderAuth({
    on() {},
    registerCommand: (name, command) => commands.set(name, command.handler),
  });
  const handle = commands.get("armetiq-providers");
  const responses = [];
  const { promise, resolve } = Promise.withResolvers();
  const ctx = {
    ui: { notify: (message) => responses.push(message) },
    modelRegistry: {
      runtime: {
        refresh: () => promise,
        getAvailableSnapshot: () => [],
        getProviders: () => [],
      },
    },
  };
  const first = "armetiq-settings-00000000-0000-4000-8000-000000000001";
  const second = "armetiq-settings-00000000-0000-4000-8000-000000000002";
  const refresh = handle(`${first} refresh`, ctx);
  await handle(second, ctx);
  resolve();
  await refresh;
  assert.deepEqual(responses, [
    `armetiq-providers:${second}:[]`,
    `armetiq-providers:${first}:{"ok":true}`,
  ]);
});
