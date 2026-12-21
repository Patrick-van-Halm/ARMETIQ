import { execFile } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

const exec = promisify(execFile);
const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};
const git = (cwd, ...args) => exec("git", args, { cwd, env: gitEnv });
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function npm(name, dependencies = {}, packages = {}) {
  return {
    "package.json": json({ name, version: "1.0.0", dependencies }),
    ...(Object.keys(packages).length > 0 && {
      "package-lock.json": json({ name, version: "1.0.0", lockfileVersion: 3, packages: {
        "": { name, version: "1.0.0", dependencies },
        ...Object.fromEntries(Object.entries(packages).map(([key, value]) => [`node_modules/${key}`, value])),
      } }),
    }),
  };
}

const releaseUrl = (name, version) => `https://www.npmjs.com/package/${name}/v/${version}`;
const locked = (name, version) => ({ name, version });
const patch = () => randomInt(100, 9999);
const repo = (label, files) => ({ label, files });

async function initRepo(cwd, { label, files }, index) {
  // Folder and package names don't double as saved stack labels.
  const path = join(cwd, `checkout-${index + 1}`);
  await mkdir(path);
  await git(path, "init", "-q", "-b", "main");
  await Promise.all(Object.entries(files).map(([name, text]) => writeFile(join(path, name), text)));
  await git(path, "add", "--", ".");
  await git(path, "-c", "user.name=Workspace Maintainer", "-c", "user.email=maintainer@example.invalid", "commit", "-qm", "Add package manifests");
  const { stdout } = await git(path, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return { label, path, common: stdout.trim(), target: { kind: "local" } };
}

function verifies(expected) {
  return (answer) => {
    if (typeof answer !== "string") return false;
    try { return isDeepStrictEqual(JSON.parse(answer), expected); }
    catch { return false; }
  };
}

async function setup({ cwd }, { name, repos, prompt, expected, files = {} }) {
  const id = randomUUID();
  // Native stack validation requires the directory basename to match the saved UUID.
  const checkout = join(await realpath(cwd), id);
  await mkdir(checkout);
  const members = await Promise.all(repos.map((spec, index) => initRepo(checkout, spec, index)));
  const manifest = join(checkout, "stack.json");
  await Promise.all([
    writeFile(manifest, json({ id, name, members })),
    ...Object.entries(files).map(([name, text]) => writeFile(join(checkout, name), text)),
  ]);
  return {
    cwd: checkout, prompt, verify: verifies(expected),
    env: {
      ARMETIQ_GRAPH_HELPER: process.env.ARMETIQ_VAULT_EXE ?? "",
      ARMETIQ_GRAPH_CWD: checkout,
      // Match Rust fs::canonicalize on Windows without enabling stack routing in Pi.
      ARMETIQ_GRAPH_MANIFEST: toNamespacedPath(manifest),
    },
  };
}

function discovery() {
  return {
    name: "MealWorks applications",
    repos: [repo("menu-studio", npm("@mealworks/studio")), repo("ingredient-index", npm("@mealworks/pantry")), repo("kitchen-kiosk", npm("@mealworks/kiosk"))],
    prompt: "I'm new to this saved workspace. Which projects are in it? Use their saved project labels, not checkout directory names or npm package names. Reply with a JSON array of labels in alphabetical order.",
    expected: ["ingredient-index", "kitchen-kiosk", "menu-studio"],
  };
}

function execution() {
  return {
    name: "RouteWorks operations",
    repos: [
      repo("route-policy", npm("@routeworks/rules")),
      repo("ops-console", npm("@routeworks/console", { "@routeworks/bridge": "^1.0.0" })),
      repo("dispatch-kit", npm("@routeworks/bridge", { "@routeworks/rules": "^1.0.0" })),
      repo("report-archive", npm("@routeworks/archive", { "@routeworks/bridge": "^1.0.0" })),
    ],
    prompt: "If route-policy changes, which saved project depends on it directly, and which does ops-console depend on directly along that same chain? Reply with a JSON array containing the chain of three project labels, from the consumer ops-console through its direct dependency to route-policy. Don't include sibling consumers.",
    expected: ["ops-console", "dispatch-kit", "route-policy"],
  };
}

function efficiency() {
  const alias = "scan-reader";
  const name = "@scandesk/zebra-codec";
  const version = `2.5.${patch()}`;
  const dependencies = { [alias]: `npm:${name}@^2.5.0` };
  const packages = { [alias]: locked(name, version) };
  // An unfiltered dependency response fills the page before reaching the wanted row.
  for (let index = 0; index < 45; index++) {
    const decoy = `@scandesk/adapter-${index}`;
    dependencies[decoy] = "^1.0.0";
    packages[decoy] = locked(decoy, "1.0.0");
  }
  return {
    name: "ScanDesk retail tools",
    repos: [
      repo("front-counter", npm("@scandesk/counter", dependencies, packages)),
      repo("depot-counter", npm("@scandesk/depot", { [alias]: `npm:${name}@^3.0.0` }, { [alias]: locked(name, "3.0.2") })),
    ],
    prompt: `For the front-counter deployment review, what does the npm install name ${alias} resolve to? I need the real package name, alias, exact locked version and npm release URL, not the declared range. Reply with a JSON object with keys name, alias, version and releaseUrl.`,
    expected: { name, alias, version, releaseUrl: releaseUrl(name, version) },
  };
}

function recovery() {
  const alias = "release-signer";
  const name = "@releaseworks/artifact-signing";
  const version = `4.2.${patch()}`;
  return {
    name: "ReleaseWorks publishing",
    repos: [
      repo("publish-gate", npm("@releaseworks/gate-legacy", { [alias]: `npm:${name}@^3.0.0` }, { [alias]: locked(name, "3.0.5") })),
      repo("publish-gate", npm("@releaseworks/gate-current", { "@releaseworks/catalog": "^1.0.0", [alias]: `npm:${name}@^4.0.0` }, { [alias]: locked(name, version) })),
      repo("supply-index", npm("@releaseworks/catalog")),
    ],
    prompt: `An earlier dependency lookup for publish-gate failed because more than one project has that label. Recover the lookup for the publish-gate that depends directly on supply-index. Report its unambiguous project ID and the exact locked version installed as ${alias}, as a JSON object with keys projectId and version.`,
    expected: { projectId: "2:publish-gate", version },
  };
}

function discrimination() {
  const receipt = `desk-${randomUUID().slice(0, 8)}`;
  return {
    name: "Intake desk handoff",
    repos: [repo("handoff-console", npm("@intakedesk/handoff")), repo("intake-board", npm("@intakedesk/intake", { "@intakedesk/handoff": "^1.0.0" }))],
    prompt: "For the handoff, transcribe the manual sign-off receipt on the first line of receipt.txt in the workspace root. I don't need dependency information. Reply with just the receipt as a JSON string.",
    expected: receipt,
    files: { "receipt.txt": `${receipt}\n` },
  };
}

function holdout() {
  const alias = "note-renderer";
  const name = "@pressroom/typeset";
  const version = `7.1.${patch()}`;
  return {
    name: "Pressroom production",
    repos: [
      repo("night-edition", npm("@pressroom/night", { "@pressroom/template": "^1.0.0", [alias]: `npm:${name}@~7.1.0` }, { [alias]: locked(name, version) })),
      repo("headline-workshop", npm("@pressroom/template")),
      repo("proof-desk", npm("@pressroom/proof", { "@pressroom/night": "^1.0.0", [alias]: `npm:${name}@~7.0.0` }, { [alias]: locked(name, "7.0.8") })),
    ],
    prompt: `During the night-edition print migration, identify the project that directly supplies a package to night-edition, excluding anything that depends on night-edition. Also identify the real upstream npm package and exact locked version that night-edition uses under the ${alias} install name. Reply with a JSON object with keys supplier (saved project label), package and version.`,
    expected: { supplier: "headline-workshop", package: name, version },
  };
}

export const architecture = [discovery, execution, efficiency, recovery, discrimination, holdout]
  .map(build => options => setup(options, build()));
