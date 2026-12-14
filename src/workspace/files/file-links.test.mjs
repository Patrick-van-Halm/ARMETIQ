import assert from "node:assert/strict";
import { test } from "node:test";
import { fileLinkLocation, toWorkspacePath } from "./file-links.ts";

test("encoded file names keep their literal hash while separate fragments target exact lines", () => {
  const href = "file:///C:/workspace/src/step%231%20test.ts#L11-L15";
  assert.equal(toWorkspacePath(href, "C:/workspace"), "src/step#1 test.ts");
  assert.deepEqual(fileLinkLocation(href), { start: 11, end: 15 });
  assert.equal(
    toWorkspacePath("src/step%231%20test.ts#L3", "C:/workspace"),
    "src/step#1 test.ts",
  );
});

test("terminal line and column are honored without treating encoded suffixes as locations", () => {
  const href = "C:/workspace/src/main.rs:22:6";
  assert.equal(toWorkspacePath(href, "C:/workspace"), "src/main.rs");
  assert.deepEqual(fileLinkLocation(href), { start: 22, end: 22, column: 6 });
  assert.equal(fileLinkLocation("report%3A22"), undefined);
  assert.equal(fileLinkLocation("main.rs#L0"), undefined);
  assert.equal(toWorkspacePath("C:/another/main.rs#L22", "C:/workspace"), null);
});
