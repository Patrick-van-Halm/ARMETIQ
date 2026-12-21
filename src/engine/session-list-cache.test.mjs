import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backgroundSessionTitle,
  createSessionListRefreshes,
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

test("a title refresh racing discovery keeps the fresh title and newly discovered siblings", async () => {
  const refreshes = createSessionListRefreshes();
  const workspace = { mainRoot: "main", root: "linked", branch: "feature" };
  const old = [{ id: "chat", title: "Old title" }];
  const saved = [{ id: "chat", title: "Saved title" }];
  const staleRead = Promise.withResolvers();
  let checkouts = [{ ...workspace, sessions: old }];
  let sessions = staleRead.promise;
  const refresh = refreshes.refreshCheckout(
    workspace,
    () => sessions,
    (result) => {
      checkouts = withCheckoutSessions(checkouts, workspace, result);
    },
  );

  const sibling = { root: "main", sessions: [{ id: "sibling" }] };
  await refreshes.discover(workspace.mainRoot, async () => {
    checkouts = [sibling, { ...workspace, sessions: old }];
  });
  sessions = Promise.resolve(saved);
  staleRead.resolve(old);
  await refresh;

  assert.equal(checkouts[0], sibling);
  assert.deepEqual(checkouts[1].sessions, saved);
});
