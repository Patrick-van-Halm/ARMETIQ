import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { test } from "node:test";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      if (!extname(specifier)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const { pendingDialogActivity } = await import("./browser-request.ts");
hooks.deregister();

const input = {
  id: "request",
  method: "input",
  placeholder: "",
  secret: false,
};

test("background browsing only needs attention when permission is pending", () => {
  const request = { ...input, title: "armetiq-browser:tabs:" };
  assert.deepEqual(pendingDialogActivity(request, true), {
    label: "Using the browser…",
    waiting: false,
  });
  assert.deepEqual(pendingDialogActivity(request, false), {
    label: "Using the browser…",
    waiting: false,
  });
  assert.deepEqual(
    pendingDialogActivity({ ...request, browserWaiting: true }, false),
    {
      label: "Open this chat to continue the browser request",
      waiting: true,
    },
  );
});

test("ordinary input still waits for the user's answer", () => {
  const request = { ...input, title: "Which project should I open?" };
  assert.deepEqual(pendingDialogActivity(request, true), {
    label: "Waiting for your answer",
    waiting: true,
  });
  assert.equal(pendingDialogActivity(undefined, true), undefined);
});
