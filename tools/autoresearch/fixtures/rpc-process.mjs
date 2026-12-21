// Windows AppContainer cannot create the named pipes used by libuv. Keep duplex
// Node protocols inside the same job: append-only input and captured output.
import "./native-paths.mjs";
import "./child-process.mjs";
import cp from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const input = process.env.ARMETIQ_RPC_INPUT;
delete process.env.ARMETIQ_RPC_INPUT;
if (input) {
  const fd = openSync(input, "r");
  const stream = Readable.from((async function* receive() {
    try {
      let ended = false;
      for (;;) {
        const bytes = Buffer.allocUnsafe(65536);
        const size = readSync(fd, bytes);
        if (size) yield bytes.subarray(0, size);
        else if (ended) return;
        else if (existsSync(`${input}.end`)) ended = true;
        else await delay(12);
      }
    } finally { closeSync(fd); }
  })(), { objectMode: false });
  Object.defineProperty(process, "stdin", { value: stream });
}

const spawn = cp.spawn;
const bin = import.meta.dirname;
// RPC EOF means the client has finished. Long-lived language servers must not
// keep the parent alive until the host forcibly terminates the job supervisor.
if (process.argv[1] === join(bin, "cli.js")) {
  process.stdin.once("end", () => setImmediate(() => process.exit(process.exitCode ?? 0)));
}
const flags = ["--preserve-symlinks", "--preserve-symlinks-main", "--import", pathToFileURL(join(bin, "rpc-process.mjs")).href];
cp.spawn = function (file, args, options = {}) {
  if (!Array.isArray(args)) return spawn(file, args, options);
  const pi = basename(file).toLowerCase() === "pi.exe";
  const node = /^(node|node\.exe)$/i.test(basename(file));
  if (!pi && !node) return spawn(file, args, options);
  const env = { ...(options.env ?? process.env), ARMETIQ_SANDBOX_STDIO_DIR: process.env.ARMETIQ_SANDBOX_STDIO_DIR };
  const command = [...flags];
  if (node && args.includes("--test") && !args.some(arg => arg.startsWith("--test-isolation"))) {
    // Node's default runner creates libuv pipes internally, bypassing the public spawn API.
    command.push("--test-isolation=none");
  }
  if (pi) {
    command.push(join(bin, "cli.js"));
    const relay = join(bin, "../extensions/stack-forge-relay.mjs");
    args = [...args, "-e", join(bin, "provider.js"), "-e", join(bin, "relay.js")];
    if (existsSync(relay)) args.push("-e", relay);
    if (env.PI_CODING_AGENT_DIR && env.PI_CODING_AGENT_DIR !== process.env.PI_CODING_AGENT_DIR) {
      mkdirSync(env.PI_CODING_AGENT_DIR, { recursive: true });
      writeFileSync(join(env.PI_CODING_AGENT_DIR, "settings.json"), JSON.stringify({ shellPath: join(bin, "sh.exe") }));
    }
    env.PI_OFFLINE = "1";
    env.NODE_OPTIONS = process.env.NODE_OPTIONS;
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_TERMINAL_PROMPT = "0";
  }
  command.push(...args);
  const stdio = options.stdio ?? "pipe";
  if (stdio !== "pipe" && stdio[0] !== "pipe") return spawn(process.execPath, command, { ...options, env });
  const dir = mkdtempSync(join(env.ARMETIQ_SANDBOX_STDIO_DIR, "rpc-"));
  const path = join(dir, "input");
  env.ARMETIQ_RPC_INPUT = path;
  const fd = openSync(path, "wx");
  let length = 0;
  const stdin = new Writable({
    write(chunk, _, done) {
      try {
        length += chunk.length;
        if (length > 32 * 1024 * 1024 || writeSync(fd, chunk) !== chunk.length) throw new Error("RPC input exceeded its bound.");
        done();
      } catch (error) { done(error); }
    },
    final(done) {
      try { writeFileSync(`${path}.end`, ""); done(); } catch (error) { done(error); }
    },
  });
  const cleanup = () => {
    stdin.destroy();
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    const child = spawn(process.execPath, command, { ...options, env, timeout: options.timeout || 170_000,
      stdio: ["ignore", ...((stdio === "pipe") ? ["pipe", "pipe"] : stdio.slice(1))] });
    child.stdin = child.stdio[0] = stdin;
    child.once("close", cleanup);
    return child;
  } catch (error) { cleanup(); throw error; }
};
syncBuiltinESMExports();
