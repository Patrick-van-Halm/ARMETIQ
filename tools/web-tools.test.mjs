import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("a Linux workspace can use the desktop browser without a host flag", async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "linux" });
  t.after(() => Object.defineProperty(process, "platform", platform));
  // Pi supplies TypeBox when loading the extension.
  const schemas = "export const Type = new Proxy({}, { get: () => (value) => value });";
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return next(specifier === "typebox" ? `data:text/javascript,${encodeURIComponent(schemas)}` : specifier, context);
    },
  });
  const { default: register } = await import("../src-tauri/src/web-tools.js").finally(() => hooks.deregister());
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
