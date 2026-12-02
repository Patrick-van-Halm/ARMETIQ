import { execFile } from "node:child_process";
import { constants, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { workspaceServers } from "./lsp-discovery.js";
import { hasSolution } from "./lsp-roots.js";
import { installedServers, serverProfiles } from "./lsp-servers.js";
import { programFinder } from "./program-finder.js";
import { managedDirectories, managedDotnet, managedGo, managedNpm, toolsHome } from "./lsp-tool-paths.js";
import { ensureUnitySolution } from "./lsp-unity.js";

const run = promisify(execFile);
const windows = process.platform === "win32";
const installTimeout = 10 * 60_000;
const lockStale = 30 * 60_000;

const npm = (pkg) => ({ tool: "npm", package: pkg });
const dotnet = (pkg, prerelease = false) => ({ tool: "dotnet", package: pkg, prerelease });
const roslyn = dotnet("roslyn-language-server", true);
const vscode = npm("vscode-langservers-extracted");

// Servers ARMETIQ can install per user without admin rights. Others keep their setup hint.
export const installRecipes = {
  python: npm("pyright"), bash: npm("bash-language-server"), yaml: npm("yaml-language-server"),
  json: vscode, html: vscode, css: vscode, svelte: npm("svelte-language-server"), php: npm("intelephense"),
  perl: npm("perlnavigator-server"), elm: npm("@elm-tooling/elm-language-server"),
  solidity: npm("@nomicfoundation/solidity-language-server"),
  csharp: roslyn, csharp_unity: roslyn, fsharp: dotnet("fsautocomplete"),
  go: { tool: "go", package: "golang.org/x/tools/gopls@latest" },
  rust: { tool: "rustup", package: "rust-analyzer" },
};
const unityCli = windows ? { tool: "winget", package: "Unity.CLI" }
  : process.platform === "darwin" ? { tool: "brew", package: "unity-cli" } : undefined;
const toolLabels = { npm: "npm", dotnet: ".NET tool", go: "go install", rustup: "rustup", winget: "winget", brew: "Homebrew" };

function installCommand(step, finder, env) {
  const program = (name) => finder.executable(name);
  switch (step.tool) {
    case "npm": {
      const prefix = managedNpm(env);
      const args = ["install", "--prefix", prefix, "--no-audit", "--no-fund", "--ignore-scripts", step.package];
      if (!windows) return program("npm") && { file: program("npm"), args, folder: prefix };
      // npm.cmd needs a shell; run npm's JS entry point with node instead.
      const node = program("node");
      const cli = node && finder.outsideWorkspace(join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js"), constants.R_OK);
      return cli && { file: node, args: [cli, ...args], folder: prefix };
    }
    case "dotnet":
      return program("dotnet") && { file: program("dotnet"), folder: managedDotnet(env), args: [
        "tool", "install", step.package, "--tool-path", managedDotnet(env), ...(step.prerelease ? ["--prerelease"] : []),
      ], env: { DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" } };
    case "go":
      return program("go") && { file: program("go"), args: ["install", step.package], folder: managedGo(env), env: { GOBIN: managedGo(env) } };
    case "rustup":
      return program("rustup") && { file: program("rustup"), args: ["component", "add", step.package] };
    case "winget":
      return program("winget") && { file: program("winget"), args: [
        "install", "--id", step.package, "--exact", "--silent", "--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity",
      ] };
    case "brew":
      return program("brew") && { file: program("brew"), args: ["install", "--cask", step.package] };
    default:
      return undefined;
  }
}

// Finds what this workspace needs that ARMETIQ can install or prepare. Nothing is started or installed.
export async function setupPlan(cwd, servers, signal, env = process.env) {
  const workspace = await realpath(cwd);
  const finder = programFinder(cwd, [env.PATH ?? "", ...managedDirectories(env)].join(delimiter));
  const steps = new Map();
  const unityRoots = new Set();
  const add = (recipe, label) => {
    const key = `${recipe.tool}:${recipe.package}`;
    if (!steps.has(key)) {
      const command = installCommand(recipe, finder, env);
      if (!command) return false;
      steps.set(key, { ...recipe, key, command, labels: new Set() });
    }
    steps.get(key).labels.add(label);
    return true;
  };
  for (const { id, root } of await workspaceServers(workspace, servers, signal)) {
    const server = servers[id];
    const recipe = installRecipes[id];
    const ready = server || (recipe && add(recipe, serverProfiles[id].label));
    if (id !== "csharp_unity" || !ready) continue;
    const unity = server?.compilerPath || finder.executable("unity") || (unityCli && add(unityCli, "Unity CLI"));
    if (unity && !hasSolution(root)) unityRoots.add(root);
  }
  return { workspace, steps: [...steps.values()], unityRoots: [...unityRoots] };
}

function planKeys(plan) {
  return [...plan.steps.map(({ key }) => key), ...plan.unityRoots.map((root) => `unity:${root}`)];
}

function readDeclined(home) {
  try {
    const value = JSON.parse(readFileSync(join(home, "declined.json"), "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function describePlan(plan, home) {
  const rows = plan.steps.map(({ labels, package: name, tool }) => `• ${[...labels].join(", ")}: ${name} (${toolLabels[tool]})`);
  rows.push(...plan.unityRoots.map((root) => `• Generate Unity project files for ${basename(root)}`));
  const notes = [`Language servers install to ${home}. Your PATH is not changed.`];
  if (plan.steps.some(({ tool }) => ["winget", "brew", "rustup"].includes(tool))) {
    notes.push("The Unity CLI and rust-analyzer install with your system package tools.");
  }
  if (plan.unityRoots.length) {
    notes.push("Generating Unity project files opens the project in Unity batch mode, which runs its editor scripts. Only continue for projects you trust.");
  }
  return `ARMETIQ found code in this project without a language server:\n\n${rows.join("\n")}\n\n${notes.join(" ")}`;
}

function acquireLock(home) {
  const lock = join(home, ".setup.lock");
  mkdirSync(home, { recursive: true });
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code !== "EEXIST" || Date.now() - statSync(lock).mtimeMs < lockStale) return undefined;
    rmSync(lock, { recursive: true, force: true });
    mkdirSync(lock);
  }
  return () => rmSync(lock, { recursive: true, force: true });
}

const firstLine = (error) => `${error.stderr || error.stdout || error.message || error}`.trim().split(/\r?\n/).at(-1)?.slice(0, 200);

// Runs once when a project opens: one prompt for everything the workspace needs, then installs lazily.
export async function offerLanguageServerSetup({ cwd, servers, navigator, ctx, signal, env = process.env }) {
  if (!ctx?.hasUI) return;
  const home = toolsHome(env);
  const plan = await setupPlan(cwd, servers, signal, env);
  const keys = planKeys(plan);
  const declined = readDeclined(home);
  if (!keys.length || keys.every((key) => declined[plan.workspace]?.includes(key))) return;
  signal?.throwIfAborted();
  const approved = await ctx.ui.confirm("Set up code intelligence for this project?", describePlan(plan, home), { signal });
  if (approved !== true) {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "declined.json"), JSON.stringify({ ...declined, [plan.workspace]: keys }, null, 2));
    return;
  }
  const release = acquireLock(home);
  if (!release) {
    ctx.ui.notify("Another ARMETIQ session is setting up language servers. Try again when it finishes.", "warning");
    return;
  }
  const failures = [];
  try {
    for (const step of plan.steps) {
      signal?.throwIfAborted();
      ctx.ui.notify(`Installing ${step.package}…`, "info");
      if (step.command.folder) mkdirSync(step.command.folder, { recursive: true });
      try {
        await run(step.command.file, step.command.args, {
          env: { ...process.env, ...step.command.env }, signal, timeout: installTimeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
        });
      } catch (error) {
        signal?.throwIfAborted();
        failures.push(`${step.package}: ${firstLine(error)}`);
      }
    }
    // The code tool and navigator share this object, so new servers are usable immediately.
    Object.assign(servers, installedServers(cwd, env.PATH ?? "", env));
    for (const root of plan.unityRoots) {
      signal?.throwIfAborted();
      // The setup prompt covered running this project's editor scripts.
      navigator.approvals.set(`csharp_unity:${root}`, Promise.resolve(true));
      ctx.ui.notify(`Generating Unity project files for ${basename(root)}…`, "info");
      await ensureUnitySolution(servers.csharp_unity ?? {}, root, signal).catch((error) => {
        signal?.throwIfAborted();
        failures.push(error.message);
      });
    }
  } finally {
    release();
  }
  ctx.ui.notify(failures.length ? `Language server setup finished with problems. ${failures.join(" ")}` : "Code intelligence is ready for this project.",
    failures.length ? "warning" : "info");
}
