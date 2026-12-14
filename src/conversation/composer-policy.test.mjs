import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canPersistConversation,
  hasComposerContent,
  isComposerSendKey,
} from "./composer-policy.ts";

test("only saved workspace conversations can persist conversation data", () => {
  const workspace = { root: "repo" };
  const session = { temporary: false, setup: false };
  assert.equal(canPersistConversation(workspace, session), true);
  assert.equal(canPersistConversation(null, session), false);
  assert.equal(
    canPersistConversation(workspace, { ...session, temporary: true }),
    false,
  );
  assert.equal(
    canPersistConversation(workspace, { ...session, setup: true }),
    false,
  );
});

test("a screenshot-only follow-up is ready to queue but an empty draft is not", () => {
  assert.equal(hasComposerContent("  ", 1), true);
  assert.equal(hasComposerContent("  ", 0), false);
});

test("modified send mode does not dispatch a multiline or composing draft", () => {
  const enter = {
    key: "Enter",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    nativeEvent: { isComposing: false },
  };
  assert.equal(isComposerSendKey(enter, false), true);
  assert.equal(isComposerSendKey(enter, true), false);
  assert.equal(isComposerSendKey({ ...enter, ctrlKey: true }, true), true);
  assert.equal(isComposerSendKey({ ...enter, metaKey: true }, true), true);
  assert.equal(isComposerSendKey({ ...enter, shiftKey: true }, false), false);
  assert.equal(
    isComposerSendKey({ ...enter, nativeEvent: { isComposing: true } }, false),
    false,
  );
});
