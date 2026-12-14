import assert from "node:assert/strict";
import { test } from "node:test";
import {
  moveAnnotationHistory,
  newAnnotationHistory,
  recordAnnotationChange,
} from "./annotation-history.ts";

test("undo restores a removed mark and groups edits to its note", () => {
  let history = newAnnotationHistory(["first mark"]);
  history = recordAnnotationChange(history, ["first mark", ""]);
  history = recordAnnotationChange(history, ["first mark", "n"], 2);
  history = recordAnnotationChange(history, ["first mark", "note"], 2);
  history = recordAnnotationChange(history, ["first mark"]);

  history = moveAnnotationHistory(history, "undo");
  assert.deepEqual(history.present, ["first mark", "note"]);
  history = moveAnnotationHistory(history, "undo");
  assert.deepEqual(history.present, ["first mark", ""]);
  history = moveAnnotationHistory(history, "redo");
  assert.deepEqual(history.present, ["first mark", "note"]);

  history = recordAnnotationChange(history, ["first mark", "updated note"], 2);
  assert.deepEqual(moveAnnotationHistory(history, "redo").present, [
    "first mark",
    "updated note",
  ]);
});
