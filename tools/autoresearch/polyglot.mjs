import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { stageInterpreter } from "./grade-sandbox-runtime.mjs";
import { gradeCommand, withGradeSandbox } from "./grade-sandbox.mjs";
import { checkout, verifierEnv } from "./projects.mjs";

// Aider's Python selection, sourced from Exercism. Keep related song variants on the same side.
export const exercises = {
  interfaces: {
    dev: ["rest-api", "grep", "grade-school", "robot-name"],
    holdout: ["paasio", "react", "phone-number", "hangman"],
  },
  structures: {
    dev: ["tree-building", "list-ops", "dot-dsl", "transpose"],
    holdout: ["zipper", "simple-linked-list", "pov", "sgf-parsing"],
  },
  algorithms: {
    dev: ["book-store", "bowling", "two-bucket", "connect", "dominoes"],
    holdout: ["go-counting", "poker", "zebra-puzzle", "variable-length-quantity", "affine-cipher"],
  },
  languages: {
    dev: ["forth", "pig-latin", "scale-generator", "proverb"],
    holdout: ["wordy", "beer-song", "bottle-song", "food-chain"],
  },
};

const revision = "7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f";
const exec = promisify(execFile);
const python = process.platform === "win32" ? "python" : "python3";
const flags = ["-I", "-B", "-S", "-X", "utf8"];

// Read once per batch. Neither the upstream .git directory nor .meta solutions reach a trial.
export async function loadExercises(ids, controls = false) {
  // Resolve before dropping PATH; never search the candidate checkout for an interpreter.
  const { stdout } = await exec(python, [...flags, "-c", "import sys, unittest; print(sys.executable)"], { timeout: 5000, windowsHide: true });
  const interpreter = stdout.trim();
  const dir = await mkdtemp(join(tmpdir(), "armetiq-aider-"));
  try {
    await checkout(dir, "Aider-AI/polyglot-benchmark", revision);
    const tasks = new Map();
    for (const id of new Set(ids)) {
      const folder = join(dir, "python", "exercises", "practice", id);
      const module = id.replaceAll("-", "_");
      const source = `${module}.py`;
      const test = `${module}_test.py`;
      const instructions = ["introduction.md", "instructions.md", "instructions.append.md"];
      const available = await readdir(join(folder, ".docs"));
      const parts = await Promise.all(instructions.filter(name => available.includes(name))
        .map(name => readFile(join(folder, ".docs", name), "utf8")));
      if (!available.includes("instructions.md")) throw new Error(`Missing instructions: ${id}`);
      const files = { [test]: await readFile(join(folder, test)) };
      if (id === "paasio") files["test_utils.py"] = await readFile(join(folder, "test_utils.py"));
      tasks.set(id, { interpreter, source, test, files, starter: await readFile(join(folder, source)), instructions: parts.join("\n\n"),
        reference: controls ? await readFile(join(folder, ".meta", "example.py")) : undefined });
    }
    return tasks;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

const runTests = `import os, sys, unittest
sys.path.insert(0, os.getcwd())
suite = unittest.defaultTestLoader.discover('.', pattern=sys.argv[1])
result = unittest.TextTestRunner().run(suite)
if result.testsRun and result.wasSuccessful() and not result.skipped:
    print('ARMETIQ verification passed')`;

export async function setupExercise(task, root, sandboxed = false) {
  const { source, test, starter, files, instructions } = task;
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  async function materialize(dir, solution) {
    for (const [name, content] of Object.entries({ ...files, [source]: solution })) await writeFile(join(dir, name), content);
  }
  await materialize(cwd, starter);
  await writeFile(join(cwd, "README.md"), instructions);
  const runtime = { command: task.interpreter, args: [...flags, "-c", runTests, test] };
  if (sandboxed) await stageInterpreter("python", runtime, root);
  return {
    cwd,
    prompt: `Implement ${source} as specified in README.md. Use only the Python standard library. Run the provided tests in ${test} and summarize the result. Change only ${source}.`,
    async verify() {
      // Execute only the submitted module with fresh trusted tests, never a modified test file.
      const grade = async (directory, { command, args, env }) => {
        await materialize(directory, await readFile(join(cwd, source)));
        const { stdout } = await exec(command, args, { cwd: directory, env, timeout: 15_000, windowsHide: true });
        return stdout.trimEnd().endsWith("ARMETIQ verification passed");
      };
      try {
        if (!sandboxed) return await grade(await mkdtemp(join(root, "check-")), { ...runtime, env: verifierEnv });
        return await withGradeSandbox(async grader => {
          const workspace = join(grader, "workspace");
          await mkdir(workspace);
          const staged = await stageInterpreter("python", runtime, grader);
          return grade(workspace, gradeCommand(grader, staged.command, staged.args));
        });
      } catch (error) {
        if (error.code === "ENOENT" && error.syscall?.startsWith("spawn")) throw error;
        return false;
      }
    },
  };
}
