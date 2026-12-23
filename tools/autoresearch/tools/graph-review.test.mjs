import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { jobsFor } from "../catalog.mjs";
import { setupTool } from "./index.mjs";

const reviews = {
  architecture: [
    { direct: ["arrival-board", "berth-planner"], indirect: ["crew-roster"] },
    { direct: ["arrival-board", "berth-planner", "crew-roster"], indirect: [] },
  ],
  contracts: [
    { missing: ["GET /stock/holds"], wrongMethod: ["POST /stock/bins"] },
    { missing: ["GET /stock/holds", "POST /stock/bins"], wrongMethod: [] },
  ],
};

for (const [mode, [answer, wrong]] of Object.entries(reviews)) {
  test(`graph ${mode} review isolates new validation from the original pack`, async t => {
    const pack = `tool:code_graph:${mode}`;
    const review = `${pack}:review`;
    assert.deepEqual(jobsFor("dev", review), jobsFor("dev", pack));
    const [job] = jobsFor("holdout", review);
    assert.equal(job.mode, mode);
    assert(!jobsFor("holdout", "tools").some(item => item.case === job.case));
    const root = await mkdtemp(join(tmpdir(), "graph-review-"));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const fixture = await setupTool(job, root);
    assert.equal(await fixture.verify(JSON.stringify(answer)), true);
    assert.equal(await fixture.verify(JSON.stringify(wrong)), false);
  });
}
