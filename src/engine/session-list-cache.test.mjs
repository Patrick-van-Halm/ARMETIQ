import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backgroundSessionTitle,
  withCheckoutSessions,
} from "./session-list-cache.ts";

test("a background chat gets its saved title without replacing sibling checkouts", () => {
  const view = {
    session: { id: "new" },
    items: [],
    run: { prompt: "Fix the sidebar\nMore details" },
  };
  const sibling = { root: "main", sessions: [] };
  const workspace = { root: "linked", branch: "feature" };
  const cached = [
    sibling,
    {
      ...workspace,
      sessions: [{ id: "new", title: "New session", empty: true }],
    },
  ];
  assert.equal(
    backgroundSessionTitle(cached, "linked", view),
    "Fix the sidebar",
  );
  const refreshed = withCheckoutSessions(cached, workspace, [
    { id: "new", title: "Sidebar alignment", empty: false },
  ]);
  assert.equal(
    backgroundSessionTitle(refreshed, "linked", view),
    "Sidebar alignment",
  );
  assert.equal(refreshed[0], sibling);
});
