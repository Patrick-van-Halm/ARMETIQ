import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileGraph } from "../../../src-tauri/src/graph-imports.js";
import { graphPage, graphRequest, scanProjects } from "../../../src-tauri/src/graph-query.js";
import { languages } from "./graph-language-cases.mjs";
import { impact, imports } from "./graph-import-cases.mjs";

async function materialize(t, setup) {
  const cwd = await mkdtemp(join(tmpdir(), "graph-import-case-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  return setup({ cwd });
}

async function scan(cwd, input) {
  const request = graphRequest(input, true);
  const report = await scanProjects(request, AbortSignal.timeout(10_000), { cwd }, fileGraph);
  const output = graphPage(report, request);
  assert.equal(report.isError, false, output);
  return output;
}

const matches = (output, pattern, map) => Array.from(output.matchAll(pattern), map);
const importRows = output => matches(output, /:\s+\S+:(\d+):\d+ (?:→ (\S+) \(|— unresolved )/g,
  ([, line, path]) => [Number(line), path ?? null]).sort(([a], [b]) => a - b);
const impactRows = output => matches(output, /: in (\S+) \((\d+) hops?\):/g,
  ([, path, hops]) => [path, Number(hops)]).sort(([a], [b]) => (a < b ? -1 : Number(a > b)));
const resolvedFiles = output => importRows(output).flatMap(([, path]) => path === null ? [] : [path]).sort();
const out = path => ({ section: "imports", path, direction: "out" });
const inbound = (path, depth = 2) => ({ section: "impact", path, depth });

test("target inventory keeps unresolved imports separate from resolved paths", async t => {
  const { cwd } = await materialize(t, imports[3]);
  const report = await scan(cwd, { ...out("lib/runner.dart"), byTarget: true });
  assert.match(report, /Resolved lib\/api\.dart from lib\/runner\.dart:2:\d+.*\n.*unresolved/);
});

test("compact graph options reject incompatible sections and values", () => {
  for (const [section, option] of [["imports", "byTarget"], ["changes", "filesOnly"], ["trace", "callsOnly"]]) {
    assert.throws(() => graphRequest({ section, [option]: "true" }, true), /Expected boolean/);
    assert.throws(() => graphRequest({ section: "contracts", [option]: true }, true), /Unexpected Code Graph field/);
  }
  assert.throws(() => graphRequest({ section: "changes", filesOnly: true, depth: 2 }, true), /Omit depth/);
});

const cases = [
  ...["game loaders", "stylesheet and compiler paths", "anchored scripts", null, null, "audit bundle"].flatMap((name, i) =>
    name ? [[languages[i], name, { section: "imports" }, resolvedFiles]] : []),
  [imports[0], "shader directives vs compiler search paths", out("shaders/map.hlsl"), importRows, [[1, "shaders/shared/palette.hlsli"], [2, "shaders/vendor.hlsli"]]],
  [imports[1], "PHP anchored includes vs runtime paths", out("web/report.php"), importRows],
  [imports[2], "scoped Zig imports under a one-call budget", out("src/zone-controller.zig"), resolvedFiles],
  [imports[3], "Dart unresolved declarations vs inferred targets", out("lib/runner.dart"), importRows, [[2, "lib/api.dart"]]],
  [imports[5], "holdout Nextflow local modules vs ambiguous candidates", out("pipeline/assemble.nf"), importRows,
    [[1, "pipeline/steps/pack/main.nf"], [2, "pipeline/steps/lint.nf"], [3, "pipeline/steps/verify.nf"]]],
  [impact[0], "Ruby reverse impact excluding load-path guesses", inbound("jobs/clock.rb"), impactRows],
  [impact[1], "TypeScript reverse impact with type-only and shortest paths", inbound("src/units.ts"), impactRows],
  [impact[2], "PowerShell depth-one review under a one-call budget", inbound("scripts/export.psm1", 1), impactRows],
  [impact[3], "Python reverse impact scoped to the exact path", inbound("apps/gate/status.py"), impactRows],
  [impact[5], "holdout QML/JavaScript impact within the requested depth", inbound("display/scripts/clock.js"), impactRows],
];

for (const [setup, name, request, parse, wrong] of cases) {
  test(name, async t => {
    const { cwd, verify } = await materialize(t, setup);
    const output = await scan(cwd, request);
    const rows = parse(output);
    assert.equal(verify(JSON.stringify(rows)), true, output);
    assert.equal(verify(JSON.stringify(rows.slice(1))), false);
    if (wrong) assert.equal(verify(JSON.stringify(wrong)), false);

    if (!request.path) {
      assert.doesNotMatch(output, /Next offset:/);
      return;
    }
    if (request.path.endsWith("zone-controller.zig")) {
      assert.doesNotMatch(output, /Next offset:/);
      const unscoped = await scan(cwd, { section: "imports" });
      assert.match(unscoped, /Next offset:/);
      assert.doesNotMatch(unscoped, /src\/zone-controller\.zig:/);
    }
    if (request.path.endsWith("export.psm1")) {
      assert.doesNotMatch(output, /Next offset:/);
      const deeper = await scan(cwd, { ...request, depth: 2 });
      assert.match(deeper, /Next offset:/);
      assert.equal(verify(JSON.stringify(parse(deeper))), false);
    }
    if (request.path.endsWith("clock.js")) {
      const deeper = await scan(cwd, { ...request, depth: 3 });
      const candidates = parse(deeper);
      assert.ok(candidates.some(([path, hops]) => path === "display/Arrival.qml" && hops === 3));
      assert.equal(verify(JSON.stringify(candidates)), false);
    }
  });
}

test("unresolved observations and unsupported entry points are distinct", async t => {
  const { cwd, verify } = await materialize(t, languages[3]);
  const output = await scan(cwd, { section: "imports" });
  assert.match(output, /unavailable for: lean4/);
  const observed = matches(output, /: (\S+):\d+:\d+ — unresolved/g, match => match[1]).sort();
  assert.ok(verify(JSON.stringify({ observed, unsupported: ["Report.lean"] })), output);
  assert.ok(!verify(JSON.stringify({ observed: [], unsupported: ["Report.lean"] })));
});

test("the rate is read from the requested data file, not Julia", async t => {
  const { cwd, verify } = await materialize(t, languages[4]);
  const csv = await readFile(join(cwd, "rates.csv"), "utf8");
  assert.ok(verify(/^Tuesday,(\d+)$/m.exec(csv)[1]));
  assert.ok(!verify("3"));
});

for (const [setup, file, prefix, decoy] of [
  [imports[4], "ops/handoff.txt", "", "fixture"],
  [impact[4], "runbooks/ownership.txt", "Owner: ", "default"],
]) {
  test(`${file} is graded independently of the dependency graph`, async t => {
    const { cwd, verify } = await materialize(t, setup);
    const [line] = (await readFile(join(cwd, file), "utf8")).split("\n");
    const receipt = line.slice(prefix.length);
    assert.equal(verify(JSON.stringify(receipt)), true);
    assert.equal(verify(JSON.stringify(decoy)), false);
    assert.equal(verify(receipt), false);
  });
}
