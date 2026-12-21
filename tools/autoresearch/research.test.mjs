import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { languages, researchVersions, setupResearch } from "./research.mjs";

for (const [suite, { tasks, file }] of Object.entries(languages)) {
  test(`${suite} prototypes and isolated checks`, {
    skip: process.env.ARMETIQ_TEST_RESEARCH !== "1" && "set ARMETIQ_TEST_RESEARCH=1 for local interpreter controls",
  }, async t => {
    await researchVersions([{ suite }]);
    for (const [id, task] of Object.entries(tasks)) {
      await t.test(id, async t => {
        const root = await mkdtemp(join(tmpdir(), "armetiq-research-"));
        t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
        const fixture = await setupResearch({ suite, case: id }, root);
        const write = code => writeFile(join(fixture.cwd, file), code);
        const probe = () => {
          const result = spawnSync(process.execPath, ["probe.mjs"], { cwd: fixture.cwd, encoding: "utf8", timeout: 25000 });
          assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        };
        const output = JSON.stringify(task.sample[1]);
        await write({ awk: `BEGIN {print ${output}}`, tcl: `puts {${task.sample[1]}}`, fsharp: `printfn "%s" ${output}` }[suite]);
        probe();
        assert.equal(await fixture.verify(), false, "hard-coded sample must fail");
        await write(task.solution);
        probe();
        await writeFile(join(fixture.cwd, "runtime.json"), "{}");
        assert.equal(await fixture.verify(), true, "reference must pass independent checks");
      });
    }
  });
}
