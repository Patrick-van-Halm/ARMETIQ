import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ARMETIQ installs an ACP agent only when its provider is used, and records it in this file.
// It is read on every lookup, so a waiting request can continue as soon as the install ends.
function manifest() {
  try {
    return JSON.parse(readFileSync(process.env.ARMETIQ_AGENTS_FILE ?? "", "utf8"));
  } catch {
    return {};
  }
}

// On a WSL or SSH machine, ARMETIQ names where agents go and which version Windows runs.
// The engine there is also a Bun runtime, so it installs and runs agents without Node.js.
function remoteAgents() {
  try {
    const remote = JSON.parse(process.env.ARMETIQ_REMOTE_AGENTS ?? "");
    return typeof remote?.dir === "string" && remote.dir.startsWith("/") ? remote : null;
  } catch {
    return null;
  }
}

export const isRemote = () => remoteAgents() !== null;

const entryPath = (spec) => join("node_modules", spec.package, "dist", "index.js");

function remoteInstalled(id) {
  const remote = remoteAgents();
  const spec = remote?.agents?.[id];
  if (!spec?.package) return null;
  const folders = existsSync(remote.dir) ? readdirSync(remote.dir).filter((name) => name.startsWith(`${id}-v`)) : [];
  // Prefer the version Windows runs; otherwise any complete install.
  const preferred = spec.version ? [`${id}-v${spec.version}`] : folders.sort().reverse();
  for (const folder of preferred) {
    const entry = join(remote.dir, folder, entryPath(spec));
    if (existsSync(entry)) return { node: process.execPath, entry, env: { BUN_BE_BUN: "1" } };
  }
  return null;
}

export function installedAgent(id) {
  if (isRemote()) return remoteInstalled(id);
  const agent = manifest().agents?.[id];
  return typeof agent?.node === "string" && typeof agent?.entry === "string" &&
    existsSync(agent.node) && existsSync(agent.entry) ? agent : null;
}

let ui = null;

// Extensions call this from `session_start` so a lookup can ask ARMETIQ for an install.
export function rememberUi(ctx) {
  ui = ctx?.ui ?? ui;
}

const WAIT_LIMIT = 15 * 60_000;
const installing = new Map();

function bunInstall(spec, cwd) {
  // A user's package manager settings must not change what ARMETIQ installs.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm_config_|bun_config_)/i.test(key)));
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["install", "--ignore-scripts", "--no-save", `${spec.package}@${spec.version ?? "latest"}`], {
      cwd, env: { ...env, BUN_BE_BUN: "1" }, timeout: WAIT_LIMIT, maxBuffer: 4 * 1024 * 1024,
    }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      const reason = String(stderr ?? "").split("\n").map((line) => line.trim()).find((line) => /error/i.test(line));
      reject(new Error(reason?.slice(0, 200) || "the package manager failed"));
    });
  });
}

// Installs the agent on this WSL or SSH machine, then removes older versions. Sessions share
// one install, so it isn't cancelled when one of them stops waiting.
async function installRemote(id) {
  const remote = remoteAgents();
  const spec = remote.agents?.[id];
  if (!spec?.package) throw new Error("ARMETIQ doesn't know this agent.");
  mkdirSync(remote.dir, { recursive: true });
  const stage = mkdtempSync(join(remote.dir, `.stage-${id}-`));
  try {
    writeFileSync(join(stage, "package.json"), "{}");
    await bunInstall(spec, stage);
    const { version } = JSON.parse(readFileSync(join(stage, "node_modules", spec.package, "package.json"), "utf8"));
    if (typeof version !== "string" || !existsSync(join(stage, entryPath(spec)))) throw new Error("the install is incomplete");
    const folder = `${id}-v${version}`;
    // Another session may have finished the same install first.
    if (!existsSync(join(remote.dir, folder))) renameSync(stage, join(remote.dir, folder));
    for (const old of readdirSync(remote.dir)) {
      if (old.startsWith(`${id}-v`) && old !== folder) rmSync(join(remote.dir, old), { recursive: true, force: true });
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// Returns the installed agent, asking ARMETIQ to install it first when needed. ARMETIQ shows
// its progress; this waits until the agent is ready, the install fails, or `signal` aborts.
export async function requireAgent(id, product, signal) {
  const ready = installedAgent(id);
  if (ready) return ready;
  if (isRemote()) {
    let install = installing.get(id);
    if (!install) {
      install = installRemote(id).finally(() => installing.delete(id));
      installing.set(id, install);
    }
    try {
      await install;
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error(`Couldn't install ${product} on this machine: ${error instanceof Error ? error.message : error}`);
    }
    const agent = installedAgent(id);
    if (!agent) throw new Error(`Couldn't install ${product} on this machine: the install is incomplete.`);
    return agent;
  }
  if (!ui) throw new Error(`${product} isn't installed yet. Restart ARMETIQ and try again.`);
  ui.notify(`armetiq-agent:${id}`);
  // ARMETIQ clears an earlier failure when it starts the new attempt, so a failure only
  // counts once it has been cleared.
  let attempting = !manifest().failures?.[id];
  const deadline = Date.now() + WAIT_LIMIT;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const agent = installedAgent(id);
    if (agent) return agent;
    const failure = manifest().failures?.[id];
    if (!failure) attempting = true;
    else if (attempting) throw new Error(`Couldn't install ${product}: ${failure}`);
  }
  throw new Error(`Installing ${product} is taking too long. Check Settings → About and try again.`);
}
