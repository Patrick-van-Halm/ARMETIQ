import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { noteEdits, otherSessionEdits } from "../src-tauri/src/mutation-check.js";

test("status flags another session's matching edit, never a later manual version", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-edits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const owner = randomUUID();
  process.env.ARMETIQ_PROCESS_OWNERS_DIR = root;
  process.env.ARMETIQ_CONVERSATION_ID = owner;
  delete process.env.ARMETIQ_SESSION_DIR;
  const file = join(root, "shared.txt");
  await writeFile(file, "first");
  const status = "## main\n M shared.txt\n";
  await noteEdits(root, { path: "other", edits: [{ path: "shared.txt" }] });
  assert.equal(await otherSessionEdits(root, status), "");
  delete process.env.ARMETIQ_CONVERSATION_ID;
  process.env.ARMETIQ_SESSION_DIR = join(root, randomUUID());
  assert.match(await otherSessionEdits(root, status), new RegExp(owner));
  await writeFile(file, "manual edit");
  assert.equal(await otherSessionEdits(root, status), "");
});
