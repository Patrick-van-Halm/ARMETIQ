import assert from "node:assert/strict";
import { test } from "node:test";
import { observeReferenceStamps } from "./reference-stamp-status.ts";

test("reference checks preserve attachment baselines and align missing paths with results", () => {
  const baseline = new Map();
  const paths = ["src/open.ts", "src/moved.ts", "src/new.ts"];
  assert.deepEqual(
    [...observeReferenceStamps(paths, ["a", "b", null], baseline)],
    [["src/new.ts", "unavailable"]],
  );
  assert.deepEqual(
    [...observeReferenceStamps(paths, ["c", null, "d"], baseline)],
    [
      ["src/open.ts", "changed"],
      ["src/moved.ts", "unavailable"],
    ],
  );
  assert.deepEqual(
    [...observeReferenceStamps(paths, ["c", "b", "d"], baseline)],
    [["src/open.ts", "changed"]],
  );
});
