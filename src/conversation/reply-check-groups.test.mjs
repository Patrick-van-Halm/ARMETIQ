import assert from "node:assert/strict";
import { test } from "node:test";
import { groupChecks } from "./reply-check-groups.ts";

const run = (id, command) => ({ id, name: "check", args: { command } });

test("runs of the same command share one group", () => {
  const groups = groupChecks([run("1", "npm test"), run("2", "npm test")]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].runs.length, 2);
});

test("groups keep the order of first appearance", () => {
  const groups = groupChecks([
    run("1", "npm test"),
    run("2", "npm run lint"),
    run("3", "npm test"),
  ]);
  assert.deepEqual(
    groups.map((g) => g.command),
    ["npm test", "npm run lint"],
  );
});

test("the last run is the latest", () => {
  const [group] = groupChecks([run("1", "a"), run("2", "a"), run("3", "a")]);
  assert.equal(group.last.id, "3");
});

test("earlier runs are listed newest first", () => {
  const [group] = groupChecks([run("1", "a"), run("2", "a"), run("3", "a")]);
  const earlier = group.runs.slice(0, -1).reverse();
  assert.deepEqual(
    earlier.map((r) => r.id),
    ["2", "1"],
  );
});
