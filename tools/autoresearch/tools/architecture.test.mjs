import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { prompt } from "../harness.mjs";
import { architecture } from "./architecture.mjs";

const extensionsDir = fileURLToPath(new URL("../../../src-tauri/src", import.meta.url));
const offlineProvider = fileURLToPath(new URL("../fixtures/offline.js", import.meta.url));
const piInstall = process.env.ARMETIQ_PI_INSTALL;
const executable = piInstall && join(piInstall, process.platform === "win32" ? "pi.exe" : "pi");
const helper = process.env.ARMETIQ_VAULT_EXE;
const nativeSkip = !helper || !existsSync(helper) ? "ARMETIQ_VAULT_EXE does not point to a built native helper"
  : !executable || !existsSync(executable) ? "ARMETIQ_PI_INSTALL does not contain Pi" : false;

async function setup(t, index) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-architecture-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  return { root, fixture: await architecture[index]({ cwd }) };
}

const callGraph = (args) => `await tools.code_graph(${JSON.stringify(args)})`;
const script = (code) => ({ name: "codemode", arguments: { code } });
const series = (...inputs) => script(`return [${inputs.map(callGraph).join(", ")}];`);
const dependency = (project, query) => ({ section: "dependencies", project, query });

async function lock(cwd, checkout, alias) {
  const lockfile = JSON.parse(await readFile(join(cwd, `checkout-${checkout}`, "package-lock.json"), "utf8"));
  return lockfile.packages[`node_modules/${alias}`];
}

const controls = [
  {
    phase: "discovery", call: series({}),
    async expect() {
      return { answer: ["ingredient-index", "kitchen-kiosk", "menu-studio"],
        wrong: ["@mealworks/kiosk", "@mealworks/pantry", "@mealworks/studio"],
        outputs: [["1:menu-studio (Local)", "2:ingredient-index (Local)", "3:kitchen-kiosk (Local)"]] };
    },
  }, {
    phase: "execution", call: series({}),
    async expect() {
      return { answer: ["ops-console", "dispatch-kit", "route-policy"],
        wrong: ["route-policy", "dispatch-kit", "ops-console"],
        outputs: [["2:ops-console -> 3:dispatch-kit (Npm)", "3:dispatch-kit -> 1:route-policy (Npm)", "4:report-archive -> 3:dispatch-kit (Npm)"]] };
    },
  }, {
    phase: "efficiency", call: series(dependency("front-counter", "scan-reader")),
    async expect(cwd) {
      const alias = "scan-reader";
      const { name, version } = await lock(cwd, 1, alias);
      const releaseUrl = `https://www.npmjs.com/package/${name}/v/${version}`;
      return { answer: { name, alias, version, releaseUrl },
        wrong: { name, alias, version: "^2.5.0", releaseUrl },
        outputs: [[`1:front-counter: Npm ${name} ${version}`, `(npm alias: ${alias}) — ${releaseUrl}`]] };
    },
  }, {
    phase: "recovery",
    call: script(`try { ${callGraph(dependency("publish-gate", "release-signer"))}; } catch (error) {
      if (!String(error).includes("Multiple projects have that label.")) throw error;
    }
    return [${callGraph({})}, ${callGraph(dependency("2:publish-gate", "release-signer"))}];`),
    async expect(cwd) {
      const { name, version } = await lock(cwd, 2, "release-signer");
      return { answer: { projectId: "2:publish-gate", version },
        wrong: { projectId: "1:publish-gate", version },
        outputs: [["Multiple projects have that label."], ["2:publish-gate -> 3:supply-index (Npm)"],
          [`2:publish-gate: Npm ${name} ${version}`]], errorIndices: [0] };
    },
  }, {
    phase: "discrimination", call: { name: "read", arguments: { path: "receipt.txt" } },
    async expect(cwd) {
      const answer = (await readFile(join(cwd, "receipt.txt"), "utf8")).trim();
      return { answer, wrong: "handoff-console", outputs: [[answer]] };
    },
  }, {
    phase: "holdout", call: series({ project: "night-edition" }, dependency("night-edition", "note-renderer")),
    async expect(cwd) {
      const { name, version } = await lock(cwd, 1, "note-renderer");
      return { answer: { supplier: "headline-workshop", package: name, version },
        wrong: { supplier: "proof-desk", package: name, version },
        outputs: [["1:night-edition -> 2:headline-workshop (Npm)", "3:proof-desk -> 1:night-edition (Npm)"],
          [`1:night-edition: Npm ${name} ${version}`, "(npm alias: note-renderer)"]] };
    },
  },
];

test("offline Pi exposes direct and transitive consumers through code_graph", { skip: nativeSkip, timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-file-graph-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  execFileSync("git", ["init", "-q"], { cwd });
  await writeFile(join(cwd, "store.js"), "export const value = 5;\n");
  await writeFile(join(cwd, "service.js"), 'export { value } from "./store.js";\n');
  await writeFile(join(cwd, "client.js"), 'import { value } from "./service.js";\n');
  const call = series(
    { section: "imports", path: "store.js", direction: "in" },
    { section: "impact", path: "store.js", query: "client.js" },
    { section: "changes", scope: "unstaged", query: "store.js" },
  );
  const evidence = [];
  const result = await prompt({
    cwd, target: "code_graph", prompt: "Which files consume store.js directly and through service.js?",
    env: { ARMETIQ_GRAPH_HELPER: helper, ARMETIQ_VAULT_EXE: "", ARMETIQ_CREDENTIAL_DIR: "", ARMETIQ_TEST_CALL: JSON.stringify(call) },
    extraExtensions: [offlineProvider],
    onRecord(event) {
      if (event.type === "tool_execution_end" && event.toolName === "code_graph") evidence.push(event.result.content[0].text);
    },
  }, root, { model: "eval-local/fixture", extensionsDir }, executable);
  assert.equal(evidence.length, 3, JSON.stringify([result.answer, evidence]));
  assert.match(evidence[0], /service\.js:1.*store\.js/);
  assert.doesNotMatch(evidence[0], /client\.js/);
  assert.match(evidence[1], /client\.js.*2 hops.*service\.js.*store\.js/);
  assert.match(evidence[2], /Changed file store\.js \(untracked\).*unstaged/);
});

for (const [index, control] of controls.entries()) {
  test(`architecture ${control.phase} grades the requested outcome`, async t => {
    const { fixture } = await setup(t, index);
    const { answer, wrong } = await control.expect(fixture.cwd);
    assert.equal(await fixture.verify(JSON.stringify(answer)), true);
    assert.equal(await fixture.verify(JSON.stringify(wrong)), false);
  });

  test(`offline Pi architecture ${control.phase} exercises the production tool catalog`, { skip: nativeSkip, timeout: 45_000 }, async t => {
    const { root, fixture } = await setup(t, index);
    const { outputs, errorIndices = [] } = await control.expect(fixture.cwd);
    const evidence = [];
    const observedTool = control.phase === "discrimination" ? "read" : "code_graph";
    const result = await prompt({
      ...fixture,
      target: "code_graph",
      env: { ...fixture.env, ARMETIQ_VAULT_EXE: "", ARMETIQ_CREDENTIAL_DIR: "", ARMETIQ_TEST_CALL: JSON.stringify(control.call) },
      extraExtensions: [offlineProvider],
      onRecord(event) {
        if (event.type === "tool_execution_end" && event.toolName === observedTool) {
          evidence.push({ text: event.result?.content?.[0]?.text, error: Boolean(event.isError || event.result?.isError) });
        }
      },
    }, root, { model: "eval-local/fixture", extensionsDir }, executable);
    assert.equal(result.targetRegistered, true);
    assert.equal(result.toolUsage.code_graph?.calls ?? 0, observedTool === "code_graph" ? outputs.length : 0, result.answer);
    assert.equal(evidence.length, outputs.length, result.answer);
    for (const [i, fragments] of outputs.entries()) {
      assert.equal(evidence[i].error, errorIndices.includes(i), evidence[i].text);
      for (const fragment of fragments) assert.ok(evidence[i].text?.includes(fragment), evidence[i].text);
    }
  });
}
