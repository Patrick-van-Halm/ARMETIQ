import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gradeCommand, stageGradeNode } from "./grade-sandbox.mjs";
import { setupExercise } from "./polyglot.mjs";
import { verifySandboxedProject } from "./projects.mjs";
import { languages, researchVersions, setupResearch } from "./research.mjs";

const skip = process.platform !== "win32" || process.env.ARMETIQ_TEST_SANDBOX_GRADING !== "1"
  ? "set ARMETIQ_TEST_SANDBOX_GRADING=1 on Windows with the launcher and interpreters installed"
  : false;

async function directory(t) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-grade-test-"));
  t.after(() => rm(root, { force: true, recursive: true, maxRetries: 10 }));
  return root;
}

test("the AppContainer project grader imports the copied submission", { skip }, async t => {
  const root = await directory(t);
  await mkdir(join(root, "src"));
  const solution = join(root, "src", "marked.ts");
  await writeFile(solution, 'export const marked = (_input: string) => "wrong";');
  const grade = () => verifySandboxedProject("marked-loose-task-checkbox", root);
  await assert.rejects(grade);
  await writeFile(solution, `export const marked = (input: string) => input.split("\\n").filter(Boolean).map(line => {
    const [, nested, check, label] = /^( *)- \\[([ x])\\] (.*)$/.exec(line);
    const checkbox = '<input ' + (check === 'x' ? 'checked="" ' : '') + 'disabled="" type="checkbox">';
    return nested ? '<li>' + checkbox + ' ' + label + '</li>' : '<li><p>' + checkbox + ' ' + label + '</p><ul>';
  }).join("");`);
  assert.equal(await grade(), true);
});

test("sandboxed Python grades the submission with trusted tests and no inherited credentials", { skip }, async t => {
  const root = await directory(t);
  const interpreter = execFileSync("python", ["-I", "-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
  t.after(() => { delete process.env.ARMETIQ_TEST_GRADE_SECRET; });
  process.env.ARMETIQ_TEST_GRADE_SECRET = "synthetic-canary";
  const task = {
    interpreter, source: "solution.py", test: "solution_test.py", instructions: "Square a number.",
    starter: "def square(x): return x\n",
    files: { "solution_test.py": "import unittest\nfrom solution import square\nclass Test(unittest.TestCase):\n def test_square(self): self.assertEqual(square(7), 49)\n" },
  };
  const fixture = await setupExercise(task, root, true);
  await writeFile(join(fixture.cwd, task.test), "raise AssertionError('The copied submission should not override the test')\n");
  assert.equal(await fixture.verify(), false);
  await writeFile(join(fixture.cwd, task.source), "import os\nassert 'ARMETIQ_TEST_GRADE_SECRET' not in os.environ\ndef square(x): return x*x\n");
  assert.equal(await fixture.verify(), true);
});

for (const [suite, { tasks, file }] of Object.entries(languages)) {
  test(`sandboxed ${suite} grades the reference on hidden inputs`, { skip }, async t => {
    const root = await directory(t);
    const [id, task] = Object.entries(tasks)[0];
    assert.ok((await researchVersions([{ suite }], true))[suite]);
    const fixture = await setupResearch({ suite, case: id }, root, true);
    const solution = join(fixture.cwd, file);
    assert.equal(await fixture.verify(), false);
    await writeFile(solution, task.solution);
    assert.equal(await fixture.verify(), true);

    const node = await stageGradeNode(root);
    const streams = join(root, "streams");
    await mkdir(streams);
    await mkdir(join(root, "profile"));
    await copyFile(new URL("../sandboxed/child-process.mjs", import.meta.url), join(root, "bin", "child-process.mjs"));
    const probe = gradeCommand(root, node.executable,
      [...node.args, "--import", "../bin/child-process.mjs", join(fixture.cwd, "probe.mjs")],
      { ARMETIQ_SANDBOX_STDIO_DIR: streams });
    const stdout = execFileSync(probe.command, probe.args, { cwd: fixture.cwd, env: probe.env, encoding: "utf8", timeout: 30_000 });
    assert.equal(stdout.trimEnd().replaceAll("\r\n", "\n"), task.sample[1].trimEnd());
  });
}
