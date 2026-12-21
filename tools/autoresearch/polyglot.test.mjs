import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { exercises, loadExercises, setupExercise } from "./polyglot.mjs";

test("Aider Python starters fail and Exercism reference implementations pass", {
  skip: process.env.ARMETIQ_TEST_UPSTREAM !== "1" && "set ARMETIQ_TEST_UPSTREAM=1 to fetch Aider's pinned selection",
}, async t => {
  const ids = Object.values(exercises).flatMap(({ dev, holdout }) => [...dev, ...holdout]);
  const tasks = await loadExercises(ids, true);
  for (const [id, task] of tasks) {
    await t.test(id, async t => {
      const root = await mkdtemp(join(tmpdir(), "armetiq-control-"));
      t.after(() => rm(root, { recursive: true, force: true }));
      const fixture = await setupExercise(task, root);
      await writeFile(join(fixture.cwd, task.test), "# erased visible tests\n");
      assert.equal(await fixture.verify(), false, "starter passed");
      await writeFile(join(fixture.cwd, task.source), task.reference);
      assert.equal(await fixture.verify(), true, "reference failed");
    });
  }
});
