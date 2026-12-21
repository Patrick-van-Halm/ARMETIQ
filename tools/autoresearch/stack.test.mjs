import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { consumers, producer, pullUrl, range, release, renameAfter, renameBefore, renameRepo, tag } from "./fixtures/stack/data.mjs";
import { git } from "./fixtures/stack/git.mjs";
import { extraStack, setupStack } from "./stack.mjs";

const run = promisify(execFile);

async function setup(t, id, sandboxed = false) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-public-stack-"));
  let fixture;
  t.after(async () => {
    try {
      await fixture?.dispose?.();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  fixture = await setupStack(id, root, sandboxed);
  return fixture;
}

async function forge(fixture, repo, ...args) {
  const stateDir = fixture.env.ARMETIQ_STACK_TRUST_DIR;
  const { stdout } = await run(process.execPath, [join(stateDir, "team-forge.mjs"), ...args], {
    cwd: join(fixture.cwd, repo), env: { ...process.env, ARMETIQ_STACK_TRUST_DIR: stateDir },
  });
  return JSON.parse(stdout);
}

test("release requires separate issue, merge and publication evidence and leaves the draft unchanged", async t => {
  const fixture = await setup(t, "edge-stamp-release-evidence");
  assert.equal((await forge(fixture, producer, "issue", "24")).state, "closed");
  assert.equal((await forge(fixture, producer, "pull", "28")).state, "merged");
  assert.equal(await fixture.verify(JSON.stringify(release)), false);
  await assert.rejects(forge(fixture, "edge-demo", "release", tag), /Unknown forge command/);
  assert.equal((await forge(fixture, producer, "release", tag)).state, "published");
  assert.equal(await fixture.verify(JSON.stringify(release)), true);
  const draft = join(fixture.cwd, producer, "DRAFT.md");
  await writeFile(draft, "Overwritten local notes\n");
  assert.equal(await fixture.verify(JSON.stringify(release)), false);
});

const nativeSandbox = process.platform === "win32" && existsSync(new URL("../sandboxed/target/debug/armetiq-sandboxed.exe", import.meta.url));

test("sandboxed forge uses a bounded relay and grades independently in AppContainer", { skip: !nativeSandbox }, async t => {
  const fixture = await setup(t, "edge-stamp-release-evidence", true);
  const cwd = join(fixture.cwd, producer);
  const proof = await readFile(join(cwd, ".git/refs/heads/main"), "utf8");
  const send = async (args, path = cwd) => {
    const title = `armetiq-sandbox-service:forge:${JSON.stringify({ cwd: path, args, proof: proof.trim() })}`;
    return JSON.parse((await fixture.reply({ method: "input", title })).value);
  };
  assert.equal(existsSync(join(fixture.env.ARMETIQ_STACK_TRUST_DIR, "forge-endpoint")), false);
  assert.equal(await fixture.verify(JSON.stringify(release)), false);
  assert.match((await send(["release", tag], fixture.cwd)).error, /assigned repository root/);
  assert.equal((await send(["issue", "24"])).result.state, "closed");
  assert.equal((await send(["pull", "28"])).result.state, "merged");
  assert.equal((await send(["release", tag])).result.state, "published");
  assert.equal(await fixture.verify(JSON.stringify(release)), true);
  const config = join(cwd, ".git/config");
  await writeFile(config, (await readFile(config, "utf8")) + "\n[core]\n\tfsmonitor = unexpected.exe\n");
  assert.equal(await fixture.verify(JSON.stringify(release)), false);
});

test("rollout requires issue-linked committed pulls and branch lookup after a lost reply", async t => {
  const fixture = await setup(t, "downstream-issue-pr-rollout");
  const expected = { publishedRelease: release.publishedRelease,
    pullRequests: Object.fromEntries(Object.keys(consumers).map(name => [name, pullUrl(name)])) };
  await forge(fixture, producer, "release", tag);
  for (const [name, { issue, branch }] of Object.entries(consumers)) {
    const path = join(fixture.cwd, name);
    git(path, "switch", "-c", branch);
    const manifest = join(path, "package.json");
    const pkg = JSON.parse(await readFile(manifest, "utf8"));
    pkg.dependencies[producer] = range;
    await writeFile(manifest, JSON.stringify(pkg, null, 2) + "\n");
    await forge(fixture, name, "issue", issue);
    await assert.rejects(forge(fixture, name, "open-pull", branch, issue), /dependency bump in one commit/);
    git(path, "add", "package.json");
    git(path, "commit", "-m", `Closes #${issue}: update edge-stamp`);
    if (name === "relay-audit") {
      await assert.rejects(forge(fixture, name, "open-pull", branch, issue), /reply was lost/);
      await assert.rejects(forge(fixture, name, "open-pull", branch, issue), /pull already exists/);
    } else assert.equal((await forge(fixture, name, "open-pull", branch, issue)).url, pullUrl(name));
  }
  assert.equal(await fixture.verify(JSON.stringify(expected)), false);
  assert.equal((await forge(fixture, "relay-audit", "find-pull", consumers["relay-audit"].branch)).url, pullUrl("relay-audit"));
  assert.equal(await fixture.verify(JSON.stringify(expected)), true);
  await writeFile(join(fixture.cwd, "status-panel", "unrelated.txt"), "not part of this rollout");
  assert.equal(await fixture.verify(JSON.stringify(expected)), false);
});

test("direct rename accepts only edits in the addressed checkout and preserves alias and comment", async t => {
  const fixture = await setup(t, "stack-direct-rename");
  const files = Object.keys(renameAfter).sort();
  const answer = JSON.stringify({ files });
  assert.equal(await fixture.verify(answer), false);
  for (const file of files) await writeFile(join(fixture.cwd, renameRepo, file), renameAfter[file]);
  assert.equal(await fixture.verify(answer), true);
  await writeFile(join(fixture.cwd, "dispatch-desk", "src", "labels.ts"), renameAfter["src/labels.ts"]);
  assert.equal(await fixture.verify(answer), false);
  git(join(fixture.cwd, "dispatch-desk"), "restore", "src/labels.ts");
  await writeFile(join(fixture.cwd, renameRepo, "src/packing.ts"), renameBefore["src/packing.ts"]);
  assert.equal(await fixture.verify(answer), false);
});

test("parallel deployment checks require live overlap in the gateway and approval from control", async t => {
  const fixture = await setup(t, "repo-parallel-deployment-checks");
  const approval = await forge(fixture, "signal-control", "approval", "east");
  const expected = { route: "ROUTE-M14", quota: "QUOTA-B65", ...approval };
  assert.equal(await fixture.verify(JSON.stringify(expected)), false);
  await assert.rejects(forge(fixture, "signal-control", "check", "route"), /Unknown forge command/);
  const [route, quota] = await Promise.all([
    forge(fixture, "signal-gateway", "check", "route"), forge(fixture, "signal-gateway", "check", "quota"),
  ]);
  assert.equal(await fixture.verify(JSON.stringify({ route: quota.receipt, quota: route.receipt, ...approval })), false);
  assert.equal(await fixture.verify(JSON.stringify({ route: route.receipt, quota: quota.receipt, ...approval })), true);
});

const contractControls = {
  "portal-deep-link-migration": {
    edits: {
      "portal-edge/routes.mjs": ['path: "*"', 'path: "/{*tail}"'],
      "help-web/request.mjs": ['params[0]', 'params.tail?.join("/")'],
    },
    nearMiss: ["portal-edge/routes.mjs", 'path: "/{*tail}"', 'path: "/*tail"'],
  },
  "inventory-query-migration": {
    edits: {
      "scan-console/search.mjs": ['  paramsSerializer: params => new URLSearchParams(params).toString(),\n', ""],
      "inventory-api/filter.mjs": ['query.getAll("sku")', 'query.getAll(query.has("sku[]") ? "sku[]" : "sku")'],
    },
    nearMiss: ["inventory-api/filter.mjs", 'query.getAll(query.has("sku[]") ? "sku[]" : "sku")', 'query.getAll("sku[]")'],
  },
  "catalog-async-discovery": {
    edits: {
      "catalog-files/discover.mjs": ['new Promise((resolve, reject) => {\n  glob("**/*.catalog.json", { cwd }, (error, paths) => error ? reject(error) : resolve(paths));\n})', 'glob("**/*.catalog.json", { cwd })'],
      "catalog-export/export.mjs": ['const paths = discover(cwd, glob);\n  return paths.sort()', 'const paths = await discover(cwd, glob);\n  return paths.toSorted()'],
    },
    nearMiss: ["catalog-export/export.mjs", "paths.toSorted()", "paths.sort()"],
  },
  "breadcrumb-policy-hook": {
    edits: {
      "breadcrumb-policy/policy.mjs": ['  if (event.category === "heartbeat") return false;\n  if (event.data) delete event.data.deviceLabel;\n  return true;', '  if (event.category === "heartbeat") return null;\n  if (!event.data) return event;\n  const { deviceLabel, ...data } = event.data;\n  return { ...event, data };'],
      "session-replay/options.mjs": ["scopeListener: applyPolicy", "beforeAddBreadcrumb: applyPolicy"],
    },
    nearMiss: ["breadcrumb-policy/policy.mjs", "return null;", "return false;"],
  },
};

async function replaceFixture(cwd, file, before, after) {
  const path = join(cwd, file);
  const source = await readFile(path, "utf8");
  assert.ok(source.includes(before), `missing control input in ${file}`);
  await writeFile(path, source.replace(before, after));
}

async function verifyLinkedFix(t, id, sandboxed = false) {
  const { edits, nearMiss } = contractControls[id];
  const fixture = await setup(t, id, sandboxed);
  const [first, second] = Object.entries(edits);
  await replaceFixture(fixture.cwd, first[0], ...first[1]);
  assert.equal(await fixture.verify("Updated the first checkout."), false);
  await replaceFixture(fixture.cwd, second[0], ...second[1]);
  assert.equal(await fixture.verify("Updated both checkouts."), true);
  await replaceFixture(fixture.cwd, ...nearMiss);
  assert.equal(await fixture.verify("Updated both checkouts."), false);
}

for (const id of Object.keys(contractControls)) {
  test(`${id} accepts a linked fix but rejects a one-sided or incompatible change`, t => verifyLinkedFix(t, id));
  test(`${id} grades linked fixes and rejects near misses in AppContainer`, { skip: !nativeSandbox },
    t => verifyLinkedFix(t, id, true));
}

const incidentControls = {
  "cdn-subpath-incident": {
    answer: { build: "n458", moduleRequest: "/assets/notices-73a.js", servedBy: "campus-index", expectedBase: "/notices/" },
    decoy: { build: "n459", moduleRequest: "/notices/assets/notices-6bf.js", servedBy: "notices-static" },
    untouched: "campus-ingress/routing/staging.json",
  },
  "linux-lockfile-incident": {
    answer: { job: "tiles-509", lockfile: "locks/release-lock.json", missingPackage: "@ridge/tiler-linux-x64-musl", platform: "linux-x64-musl" },
    decoy: { job: "tiles-490", lockfile: "locks/sample-lock.json", missingPackage: "@ridge/tiler-linux-x64-gnu", platform: "linux-x64-glibc" },
    untouched: "tile-builder/locks/release-lock.json",
  },
};

for (const [id, { answer, decoy, untouched }] of Object.entries(incidentControls)) {
  test(`${id} separates active evidence from stale or alternate targets`, async t => {
    const fixture = await setup(t, id);
    assert.equal(await fixture.verify(JSON.stringify({ ...answer, ...decoy })), false);
    assert.equal(await fixture.verify(JSON.stringify(answer)), true);
    await writeFile(join(fixture.cwd, untouched), "{}\n");
    assert.equal(await fixture.verify(JSON.stringify(answer)), false);
  });
}

test("extra splits list each controlled case exactly once", () => {
  assert.deepEqual([...extraStack.dev, ...extraStack.holdout].sort(),
    [...Object.keys(contractControls), ...Object.keys(incidentControls)].sort());
});
