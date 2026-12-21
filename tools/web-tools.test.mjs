import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { test } from "node:test";

async function loadExtension(name) {
  // Pi supplies TypeBox when loading the extension.
  const schemas = "export const Type = new Proxy({}, { get: () => (value) => value });";
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return next(specifier === "typebox" ? `data:text/javascript,${encodeURIComponent(schemas)}` : specifier, context);
    },
  });
  return import(`../src-tauri/src/${name}.js`).finally(() => hooks.deregister());
}

test("nested screenshots return a readable session path instead of losing the image", async (t) => {
  const { registerComputerUse } = await loadExtension("computer-use");
  const handlers = new Map();
  registerComputerUse({ on: (name, fn) => handlers.set(name, fn), registerTool() {} });
  const close = handlers.get("session_shutdown");
  t.after(close);
  const handle = handlers.get("tool_result");
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  const event = {
    toolName: "computer_use", input: { action: "screenshot" },
    content: [{ type: "image", mimeType: "image/png", data }],
  };
  assert.equal(await handle(event, {}), undefined, "direct calls retain the image");
  const nested = { ...event, parentToolCallId: "script" };
  assert.equal(await handle({ ...nested, isError: true }, {}), undefined, "preserve denials");
  const { content } = await handle(nested, {});
  assert.equal(content.length, 1);
  const path = content[0].text;
  assert.match(path, /\.png$/);
  assert.equal((await readFile(path)).toString("base64"), data);
  await close();
  await assert.rejects(readFile(path), { code: "ENOENT" });
});

test("a Linux workspace can use the desktop browser without a host flag", async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "linux" });
  t.after(() => Object.defineProperty(process, "platform", platform));
  const { default: register } = await loadExtension("web-tools");
  const tools = new Map();
  register({ on() {}, registerTool: (tool) => tools.set(tool.name, tool) });
  const browser = tools.get("browser_use");
  assert.ok(browser, "browser_use should be registered");
  const ui = {
    input: async (request) => {
      assert.equal(request, 'armetiq-browser:click:{"index":2}');
      return JSON.stringify({ text: "Next page" });
    },
  };
  const result = await browser.execute("id", { action: "click", index: 2 }, undefined, undefined, { hasUI: true, ui });
  assert.equal(result.content[0].text, "Next page");
});
