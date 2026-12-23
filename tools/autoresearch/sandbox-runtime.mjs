import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { needsGraphHelper } from "./tools/index.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const native = resolve(here, "../sandboxed");
export const runner = join(native, "target/debug/armetiq-sandboxed.exe");
const execute = promisify(execFile);

export function cleanEnvironment(root) {
  const system = process.env.SystemRoot;
  const home = join(root, "profile");
  const git = join(process.env.ProgramFiles, "Git/mingw64/bin");
  return {
    SystemRoot: system, WINDIR: system, COMSPEC: join(system, "System32/cmd.exe"),
    PATH: [join(root, "bin"), join(root, "runtime"), git, join(system, "System32")].join(";"),
    PATHEXT: ".EXE;.CMD;.BAT", HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TEMP: home, TMP: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
  };
}

export async function validateTree(root) {
  await execute(runner, ["--validate", root], { windowsHide: true, timeout: 60_000 });
}

export function installation() {
  if (process.platform !== "win32") throw new Error("Sandboxed execution requires Windows.");
  const prefix = process.env.ARMETIQ_PI_NODE;
  if (!prefix) throw new Error("Set ARMETIQ_PI_NODE to the isolated npm prefix described in program.md.");
  return resolve(prefix);
}

const shellHash = "36b266923fc5765b42f5f981319f39568498fba60b53ccf26e8fc1e575e2a9a9";

export async function runtimeIdentity() {
  const prefix = installation();
  const digest = async file => createHash("sha256").update(await readFile(file)).digest("hex");
  const shell = await digest(join(prefix, "sh.exe"));
  if (shell !== shellHash) throw new Error("Expected the pinned Windows shell from program.md.");
  return { shell, rg: await digest(join(prefix, "rg.exe")), fd: await digest(join(prefix, "fd.exe")), launcher: await digest(runner), node: await digest(process.execPath),
    npm: await digest(join(process.env.ProgramFiles, "nodejs/node_modules/npm/package.json")),
    packages: await digest(join(prefix, "package-lock.json")), git: await digest(join(process.env.ProgramFiles, "Git/mingw64/bin/git.exe")) };
}

// Do not let cleanup race outstanding writes when a sibling fails.
export async function drain(tasks) {
  const results = await Promise.allSettled(tasks);
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
  return results.map(result => result.value);
}

// Independent copies only: the worker can modify its runtime.
async function copyRuntime(source, destination, omit = []) {
  const pending = [""];
  const files = [];
  while (pending.length) {
    const name = pending.pop();
    const from = join(source, name);
    const to = join(destination, name);
    await mkdir(to, { recursive: true });
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const file = join(name, entry.name);
      if (omit.includes(file)) continue;
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile()) files.push(file);
      else throw new Error("Unexpected link or device in sandbox runtime.");
    }
  }
  const workers = Array.from({ length: 8 }, async () => {
    while (files.length) {
      const file = files.pop();
      await copyFile(join(source, file), join(destination, file));
    }
  });
  await drain(workers);
}

export async function stageRuntime(root, job, provider) {
  const modules = join(installation(), "node_modules");
  const pi = join(modules, "@earendil-works/pi-coding-agent");
  const bin = join(root, "bin");
  const executable = join(bin, "node.exe");
  if (JSON.parse(await readFile(join(pi, "package.json"), "utf8")).version !== "1.10.0") throw new Error("Expected Pi 1.10.0.");
  for (const dir of [bin, join(root, "profile"), join(root, "streams")]) await mkdir(dir);
  await copyRuntime(join(pi, "dist/bundle"), bin);
  for (const dependency of ["jiti", "quickjs-wasi"]) {
    await copyRuntime(join(modules, dependency), join(root, "node_modules", dependency));
  }
  // Use only npm from the trusted system Node distribution, never a project shim.
  const npm = join(process.env.ProgramFiles, "nodejs/node_modules/npm");
  await copyRuntime(npm, join(bin, "node_modules/npm"), ["docs", "man", "html"]);
  await writeFile(join(bin, "npm.cmd"), '@node "%~dp0node_modules\\npm\\bin\\npm-cli.js" %*\r\n');
  await copyFile(join(pi, "package.json"), join(bin, "package.json"));
  await copyFile(process.execPath, executable);
  const shell = await readFile(join(installation(), "sh.exe"));
  if (createHash("sha256").update(shell).digest("hex") !== shellHash) throw new Error("Unexpected Windows shell.");
  await writeFile(join(bin, "sh.exe"), shell);
  for (const file of ["rg.exe", "fd.exe"]) await copyFile(join(installation(), file), join(bin, file));
  for (const file of ["native-paths.mjs", "rpc-process.mjs", "relay.js"]) {
    await copyFile(join(here, "fixtures", file), join(bin, file));
  }
  await copyFile(join(native, "child-process.mjs"), join(bin, "child-process.mjs"));
  await copyFile(join(here, "fixtures", provider), join(bin, "provider.js"));
  if (needsGraphHelper(job.mode) || job.suite === "stack" || ["repo_work", "repo_steer", "checkout_mcp"].includes(job.target)) {
    if (!process.env.ARMETIQ_VAULT_EXE) throw new Error("Set ARMETIQ_VAULT_EXE to the native ARMETIQ helper binary.");
    await copyFile(process.env.ARMETIQ_VAULT_EXE, join(bin, "armetiq.exe"));
  }
  return executable;
}

export async function stageRelay(root) {
  const worker = join(root, "extensions/pi-rpc-worker.js");
  const code = await readFile(worker, "utf8");
  const marker = "onRecord?.(record);";
  if (code.split(marker).length !== 2) throw new Error("Unsupported Pi worker relay version.");
  const relay = await readFile(join(here, "fixtures/nested-worker.js"), "utf8");
  await writeFile(worker, `${code.replace(marker, `if (!forwardInput(this, record)) ${marker}`)}\n${relay}`);
}

export async function sandboxLaunch({ root, executable, args, env }) {
  const bin = dirname(executable);
  const clean = cleanEnvironment(root);
  // Only fixture-owned values are supplied by launchOptions. Never inherit provider,
  // credential, proxy or host PATH settings, including indirectly via stack workers.
  for (const [key, value] of Object.entries(env)) {
    if (!/^(?:PI_CODING_AGENT_(?:SESSION_)?DIR|ARMETIQ_(?:SESSION_DIR|SPEED_FILE|MEMORY_DIR|STACK_(?:USAGE|MANIFEST|TRUST_DIR|SKILLS|PI|WORKER_SCRATCH|NATIVE|HELPER_EXE)|PI_INSTALL|DEFERRED_TOOLS|AGENT_DESKTOP_BIN|GRAPH_(?:CWD|MANIFEST|HELPER)|SUBAGENT_(?:ROLE|ID|ARGS|FILE|ROSTER)|BENCH_(?:USAGE|CATALOG|RECEIPT|DESKTOP)))$/.test(key)) continue;
    if (["ARMETIQ_STACK_HELPER_EXE", "ARMETIQ_GRAPH_HELPER"].includes(key)) clean[key] = join(bin, "armetiq.exe");
    else clean[key] = value;
  }
  if (env.PATH) {
    const local = env.PATH.split(";").filter(dir => dir.startsWith(`${root}\\`) && !relative(root, dir).startsWith(".."));
    clean.PATH = [...local, clean.PATH].join(";");
  }
  await writeFile(join(clean.PI_CODING_AGENT_DIR, "settings.json"), JSON.stringify({ shellPath: join(bin, "sh.exe") }), { flag: "wx" });
  clean.PI_OFFLINE = "1";
  clean.SHELL = join(bin, "sh.exe");
  clean.npm_config_offline = "true";
  clean.npm_config_script_shell = join(bin, "sh.exe");
  clean.npm_config_audit = "false";
  clean.NODE_OPTIONS = `--test-isolation=none --preserve-symlinks --preserve-symlinks-main --import=${pathToFileURL(join(bin, "rpc-process.mjs")).href}`;
  clean.ARMETIQ_SANDBOX_STDIO_DIR = join(root, "streams");
  clean.ARMETIQ_PI_INSTALL ??= bin;
  if (clean.ARMETIQ_STACK_PI) clean.ARMETIQ_STACK_PI = join(bin, "pi.exe");
  for (const [i, arg] of args.entries()) {
    if (args[i - 1] !== "-e" || arg.startsWith("builtin:") || arg.startsWith(`${root}\\`)) continue;
    if (!["catalog-observer.js", "receipt-source.mjs", "catalog-source.mjs"].includes(basename(arg))) throw new Error("Unstaged extension.");
    args[i] = join(bin, basename(arg));
    await copyFile(arg, args[i]);
  }
  // Allow the supervisor to drain the entire job and remove its Windows profile.
  return { executable: runner, env: clean, args, shutdownMs: 10_000,
    prefix: [root, executable, "--import", pathToFileURL(join(bin, "rpc-process.mjs")).href, "--preserve-symlinks", "--preserve-symlinks-main", join(bin, "cli.js")] };
}
