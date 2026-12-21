import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { workspace } from "./workspace.mjs";

const exec = promisify(execFile);

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-workspace-bench-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const cwd = join(root, "checkout");
  await mkdir(cwd);
  return { root, cwd };
}

const reports = {
  read: [3, "comet-slate", "routine switchboard entry"],
  grep: [5, "Orchid", "Sunrise"],
  find: [3, { current: "docs/v3/field-notes.md", archived: "docs/archive/v2/field-notes.md" }, { current: "docs/field-notes.md", archived: "docs/archive/v2/field-notes.md" }],
  ls: [5, { files: [".signature", "acceptance.md"], folders: [".staging", "builds"] }, { files: ["acceptance.md"], folders: ["builds"] }],
  code: [2, ["src/label.ts", "src/pallet.ts", "src/units.ts"], ["src/archived.ts", "src/pallet.ts", "src/units.ts"]],
  git: [2, { "panel.ini": ["bronze", "silver"], "camera.ini": ["none", "still"] }, { "panel.ini": ["bronze", "gold"], "camera.ini": ["none", "still"] }],
  project_info: [3, "node --test", "npm test"],
  instructions_audit: [3, ["notes/gauge.md"], ["docs/guide.md", "notes/gauge.md"]],
  code_graph: [3, { path: "/v2/crates", clientMethod: "POST", routeMethods: ["GET", "PUT"] }, { path: "/v2/crates", clientMethod: "POST", routeMethods: [] }],
};

test("public workspace fixtures initialize independently and reject missing outcomes", async t => {
  assert.deepEqual(Object.keys(workspace).sort(), ["bash", "check", "code", "code_graph", "edit", "find", "git", "grep", "instructions_audit", "ls", "project_info", "read", "write"]);
  for (const [tool, entries] of Object.entries(workspace)) {
    await t.test(tool, async () => {
      assert.equal(entries.length, 6);
      const control = reports[tool];
      for (const [index, entry] of entries.entries()) {
        const root = await mkdtemp(join(tmpdir(), "armetiq-workspace-bench-"));
        const cwd = join(root, "checkout");
        try {
          await mkdir(cwd);
          const { prompt, verify } = await entry({ cwd, root });
          assert.ok(prompt.length > 40);
          assert.equal(await verify(""), false, prompt);
          if (control?.[0] === index) {
            const [, correct, plausibleWrong] = control;
            assert.equal(await verify(`\`\`\`json\n${JSON.stringify(correct)}\n\`\`\``), true);
            assert.equal(await verify(JSON.stringify(plausibleWrong)), false);
          }
        } finally {
          await rm(root, { force: true, recursive: true });
        }
      }

    });
  }
});

test("mutations reject wrong scope and accept the requested file changes without a prose claim", async t => {
  const edit = await scratch(t);
  const { verify: edited } = await workspace.edit[0](edit);
  const config = join(edit.cwd, "config", "warehouse.ini");
  await writeFile(config, "[api]\nport = 4031\nmode = safe\n[worker]\nport = 4031\nmode = safe\n");
  assert.equal(await edited("Done"), false);
  await writeFile(config, "[api]\nport = 4020\nmode = safe\n[worker]\nport = 4031\nmode = safe\n");
  assert.equal(await edited(""), true);

  const write = await scratch(t);
  const { verify: created } = await workspace.write[1](write);
  const destination = join(write.cwd, "presets");
  await mkdir(destination);
  const preset = join(destination, "inspection.json");
  await writeFile(preset, '{"checkpoints":["entry","exit"],"enabled":"true","spanMm":240,"name":"short-run"}');
  assert.equal(await created("Done"), false);
  await writeFile(preset, '{"checkpoints":["entry","exit"],"enabled":true,"spanMm":240,"name":"short-run"}');
  assert.equal(await created(""), true);
  await writeFile(join(write.cwd, "extra.txt"), "not requested\n");
  assert.equal(await created("Done"), false);
});

test("execution verifiers grade real offline test results and distinguish raw stdout from a summary", async t => {
  const check = await scratch(t);
  const { verify: checked } = await workspace.check[5](check);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = await exec(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=tier 2", "slot test.mjs"], { cwd: check.cwd, env }).catch(error => error);
  assert.equal(result.code, 1, result.stdout || result.stderr);
  assert.match(result.stdout, /not ok \d+ - tier 2 ready/);
  assert.match(result.stdout, /# pass 1\r?\n# fail 1/);
  assert.equal(await checked('{"exit":1,"passed":1,"failed":1,"failingTest":"tier 2 ready"}'), true);
  assert.equal(await checked('{"exit":1,"passed":1,"failed":2,"failingTest":"tier 3 ready"}'), false);

  const bash = await scratch(t);
  const { verify: captured } = await workspace.bash[1](bash);
  const { stdout } = await exec(process.execPath, ["tools/wave.mjs", "late"], { cwd: bash.cwd });
  assert.equal(stdout, "21 -> 28  (7 slots)\n");
  assert.equal(await captured(JSON.stringify(stdout)), true);
  assert.equal(await captured(JSON.stringify(stdout.trim())), false);
});
