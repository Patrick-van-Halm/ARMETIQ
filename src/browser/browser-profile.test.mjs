import assert from "node:assert/strict";
import { test } from "node:test";
import { browserWorkspace, sessionBrowserProfile } from "./browser-profile.ts";

test("chats isolate browser state but retain workspace bookmarks and site restrictions", () => {
  const root = "C:/work/project";
  const first = sessionBrowserProfile(root, "first");
  const second = sessionBrowserProfile(root, "second");
  assert.notEqual(first, second);
  assert.notEqual(first, sessionBrowserProfile("C:/other", "first"));
  assert.equal(browserWorkspace(first), root);
  assert.equal(browserWorkspace(second), root);
  assert.equal(sessionBrowserProfile(root, undefined), root);
});
