import assert from "node:assert/strict";
import test from "node:test";
import { readingKeys } from "./reading-keys.ts";

test("reading anchors survive replay, including repeated timestamps and split replies", () => {
  function replay() {
    return readingKeys([
      { kind: "user", message: { id: crypto.randomUUID(), sentAt: 123 } },
      { kind: "assistant", id: crypto.randomUUID() },
      { kind: "compaction", marker: { id: crypto.randomUUID() } },
      { kind: "assistant", id: crypto.randomUUID() },
      { kind: "user", message: { id: crypto.randomUUID(), sentAt: 123 } },
    ]);
  }
  const anchors = replay();
  assert.equal(new Set(anchors).size, 5);
  assert.deepEqual(replay(), anchors);
});
