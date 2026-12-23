import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { graphPage } from "../../../src-tauri/src/graph-query.js";
import { localContracts } from "../../../src-tauri/src/local-contracts.js";
import { dependencies } from "./architecture.mjs";
import { evidence } from "./workspace.mjs";

async function fixture(t, setup, answer, wrong) {
  const cwd = await mkdtemp(join(tmpdir(), "graph-evidence-"));
  t.after(() => rm(cwd, { force: true, recursive: true, maxRetries: 5 }));
  const task = await setup({ cwd });
  assert.equal(await task.verify(JSON.stringify(answer)), true);
  assert.equal(await task.verify(JSON.stringify(wrong)), false);
  return { cwd, ...task };
}

const contractChecks = [
  [{ compatible: ["GET /stock/counts"], absent: ["GET /stock/lots"] }, { compatible: [], absent: ["GET /stock/counts", "GET /stock/lots"] }, /counts .*compatible route.*lots .*No matching route/s],
  [{ ambiguous: true, candidates: ["mirror.js:1", "routes.js:2"] }, { ambiguous: false, candidates: ["routes.js:2"] }, /mirror.js:1:.*routes.js:2:.*ambiguous;/],
  [{ paired: "zoning.ready", publisherOnly: "zoning.retired", subscriberOnly: "zoning.pending" }, { paired: null, publisherOnly: null, subscriberOnly: "zoning.ready" }, /pending .*no observed provider.*ready .*name matches.*retired .*no observed consumer/s],
  [{ suffix: "/edge/status", wrongMethod: "/edge/jobs", host: "monitor.example.invalid" }, { suffix: null, wrongMethod: "/edge/jobs", host: "monitor.example.invalid" }, /jobs .*method mismatch.*External HTTP call to monitor.example.invalid.*status .*suffix only/s],
  ["GET /x", "/x"],
  [{ matched: "GET /units/17", methodMismatch: "POST /units/17", missing: "GET /units/17/notes" }, { matched: "GET /units/17", methodMismatch: null, missing: "POST /units/17" }, /GET \/units\/17 .*compatible route.*notes .*No matching route.*POST \/units\/17 .*method mismatch/s],
];

for (const [i, [answer, wrong, proof]] of contractChecks.entries()) {
  test(`contract evidence ${i} distinguishes supported outcomes from misleading text`, async t => {
    const { cwd } = await fixture(t, evidence[i], answer, wrong);
    if (!proof) return;
    const report = await localContracts(cwd);
    const page = offset => graphPage(report, { section: "contracts", offset });
    let output = page(0);
    if (i === 2) {
      assert.doesNotMatch(output, /zoning\./);
      while (true) {
        const next = /Next offset: (\d+)/.exec(output);
        if (!next) break;
        const following = page(Number(next[1]));
        assert.notEqual(following, output);
        output = following;
      }
      assert.match(output, /zoning\.retired/);
      output = graphPage(report, { section: "contracts", query: "ZONING." });
      assert.doesNotMatch(output, /partial|archive\.|Next offset/);
    }
    assert.match(output, proof);
  });
}

const dependencyChecks = [
  [{ "package.json": "^1", "clients/desk/package.json": "^2" }, { "package.json": "^1" }, /clients\/desk\/package.json:dependencies.ink/],
  [{ manifest: "native/mix/Cargo.toml", lockfile: "native/Cargo.lock", version: "1.2.0" }, { manifest: "native/mix/Cargo.toml", lockfile: "native/Cargo.lock", version: "1.9.0" }, /tempo 1\.2\.0 .*native\/mix\/Cargo.toml:.*native\/Cargo.lock/],
  [{ name: "@press/labels", version: "4.1.7", lockfile: "units/台北/package-lock.json" }, { name: "zebra", version: "4.1.7", lockfile: "package-lock.json" }, /@press\/labels 4\.1\.7 .*alias: zebra.*units\/台北\/package-lock.json/],
  [{ map: "2.5.0", legacy: null }, { map: "2.5.0", legacy: "1.4.0" }, /tides 2\.5\.0 .*plugins\/map.*tides exact version not found .*plugins\/legacy/s],
  ["canary", "1.0.0"],
  [{ atlas: "1.5.0", globe: "1.8.0" }, { atlas: "1.1.0", globe: "1.8.0" }, /atlas: Npm compass 1\.5\.0 .*globe: Npm compass 1\.8\.0/s],
];

for (const [i, [answer, wrong, proof]] of dependencyChecks.entries()) {
  test(`dependency ownership ${i} rejects the decoy and agrees with the configured helper`, async t => {
    const { env } = await fixture(t, dependencies[i], answer, wrong);
    if (!proof || !env.ARMETIQ_GRAPH_HELPER) return;
    const scan = query => JSON.parse(execFileSync(env.ARMETIQ_GRAPH_HELPER, ["--armetiq-code-graph"], {
      env: { ...process.env, ...env }, encoding: "utf8", timeout: 30_000,
      input: `${JSON.stringify({ section: "dependencies", query })}\n`,
    }));
    if (i === 2) {
      const first = scan("");
      assert.ok(first.nextOffset > 0);
      assert.doesNotMatch(first.text, /zebra/);
    }
    assert.match(scan(i === 2 ? "zebra" : "").text, proof);
  });
}
