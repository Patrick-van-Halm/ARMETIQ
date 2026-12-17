import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("the Actions button receives the dropdown trigger attributes", async () => {
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false },
  });
  try {
    const { WorkspaceActions } = await vite.ssrLoadModule(
      "/src/workspace/workspace-actions.tsx",
    );
    const html = renderToStaticMarkup(
      createElement(WorkspaceActions, { cwd: ".", project: "test" }),
    );
    const trigger = html.match(/<button\b[^>]*aria-label="Actions"[^>]*>/)?.[0];
    assert.ok(trigger, "Actions button is rendered");
    assert.match(trigger, /aria-haspopup="menu"/);
    assert.match(trigger, /aria-expanded="false"/);
  } finally {
    await vite.close();
  }
});
