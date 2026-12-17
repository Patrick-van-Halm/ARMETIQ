import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionBrowserProfile } from "../browser/browser-profile.ts";
import { browserPaneKey, readPanes } from "./pane-state.ts";

test("closing the browser in another chat leaves the first chat open", () => {
  const root = "C:/work/project";
  const first = sessionBrowserProfile(root, "first");
  const second = sessionBrowserProfile(root, "second");
  const saved = new Map([
    [`panes:${root}`, "browser,console,files"],
    [browserPaneKey(first), "true"],
  ]);
  const panes = (profile) => readPanes(root, profile, (key) => saved.get(key));

  assert.equal(panes(second).browser, false);
  saved.set(browserPaneKey(second), "false");
  assert.equal(panes(first).browser, true);
  assert.equal(panes(first).files, false);
  assert.equal(panes(first).console, true);
});
