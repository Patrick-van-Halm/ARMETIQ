import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { setupProject } from "./projects.mjs";
import { extraProjects } from "./upstream-extra.mjs";

const exec = promisify(execFile);
const upstream = process.env.ARMETIQ_TEST_UPSTREAM === "1";

const controls = [
  ...Object.entries(extraProjects).map(([id, { repo, fixed }]) => [id, repo, fixed]),
  ["commander-unicode-variadics", "tj/commander.js", "a9f06ddfe1a97c932579370a1b4e727f7fa511a7"],
  ["dayjs-invalid-timezone", "iamkun/dayjs", "dad46e6fe5198d77d87ed3b121937f77adaee0a6"],
  ["ini-whitespace-only-lines", "npm/ini", "fa2c17e6e5f4ebaec30e08653b9603049c8cf0c3"],
  ["marked-loose-task-checkbox", "markedjs/marked", "b8cf7dc5929331d3014555babc33bcda0dae4999"],
];

for (const [id, repo, fixed] of controls) {
  test(`${id}: rejects the buggy parent and accepts the upstream fix`, {
    skip: !upstream && "set ARMETIQ_TEST_UPSTREAM=1 to fetch the public revisions",
  }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "armetiq-project-control-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const { cwd, verify } = await setupProject(id, root);
    assert.equal(await verify("Fixed it."), false);

    const options = { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout: 60_000 };
    await exec("git", ["fetch", "--quiet", "--no-tags", "--depth=1", `https://github.com/${repo}.git`, fixed], options);
    await exec("git", ["checkout", "--quiet", "--detach", fixed], options);
    assert.equal(await verify("Fixed it."), true);

    if (id === "commander-unicode-variadics") {
      await t.test("candidate code does not inherit the runner's environment", async (t) => {
        t.mock.property(process, "env", {
          ...process.env,
          ARMETIQ_TEST_PROVIDER_SECRET: "fake-provider-key",
          ARMETIQ_TEST_RUNTIME_STATE: "fake-runner-state",
          NODE_V8_COVERAGE: join(root, "coverage"),
        });
        await appendFile(join(cwd, "index.js"), `
if (process.env.ARMETIQ_TEST_PROVIDER_SECRET || process.env.ARMETIQ_TEST_RUNTIME_STATE ||
    process.env.NODE_V8_COVERAGE || process.env.PATH || process.env.USERPROFILE) {
  throw new Error("Candidate inherited runner environment");
}
`);
        assert.equal(await verify("Fixed it."), true);
      });
    }
  });
}
