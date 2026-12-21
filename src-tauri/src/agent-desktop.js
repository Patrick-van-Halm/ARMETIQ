import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

const session = randomUUID();
const lifetime = new AbortController();
const active = new Set();
const timeout = 10_000;
const maxBuffer = 8 * 1024 * 1024;
const maxInput = 128 * 1024;
let stateRoot;
let closing;

function windowId(value) {
  return /^w-\d{1,20}$/u.test(value);
}

function ref(value) {
  return /^@[\w-]{1,64}:e\d{1,10}$/u.test(value);
}

function allowedArgs(args, stdin) {
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) return false;
  if (args[0] !== "set-value" && stdin !== undefined) return false;
  // Match whole invocations. In particular, do not accept CLI-wide flags or path outputs.
  switch (args[0]) {
    case "list-windows":
      return args.length === 1;
    case "snapshot":
      return args.length === 7 && args[1] === "--window-id" && windowId(args[2]) &&
        args[3] === "--max-depth" && args[4] === "32" && args[5] === "--timeout-ms" && args[6] === "6000";
    case "click":
      return args.length === 2 && ref(args[1]);
    case "set-value":
      return (
        args.length === 3 &&
        ref(args[1]) &&
        args[2] === "--stdin" &&
        typeof stdin === "string" &&
        Buffer.byteLength(stdin, "utf8") <= maxInput
      );
    case "screenshot":
      return args.length === 3 && args[1] === "--window-id" && windowId(args[2]);
    default:
      return false;
  }
}

function executablePath() {
  const path = process.env.ARMETIQ_AGENT_DESKTOP_BIN;
  if (
    process.platform !== "win32" ||
    !path ||
    !win32.isAbsolute(path) ||
    win32.parse(path).root.length < 3 ||
    !/\.exe$/i.test(path)
  ) {
    throw new Error("ARMETIQ's native desktop driver is not installed for this platform.");
  }
  return path;
}

function childEnv(root) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith("AGENT_DESKTOP_")) delete env[key];
  }
  env.AGENT_DESKTOP_HOME = root;
  return env;
}

function runChild(binary, args, stdin, root, signal) {
  return new Promise((resolve) => {
    let result;
    let inputFailed = false;
    const child = execFile(
      binary,
      ["--session", session, ...args],
      {
        cwd: root,
        env: childEnv(root),
        shell: false,
        windowsHide: true,
        timeout,
        maxBuffer,
        killSignal: "SIGKILL",
        signal,
      },
      (error, stdout) => {
        result = { error, stdout };
      },
    );
    // Wait for process termination before cleanup; execFile can report an abort before exit.
    child.once("close", () => resolve({ ...result, inputFailed }));
    child.stdin.on("error", () => {
      inputFailed = true;
    });
    child.stdin.end(stdin);
  });
}

function cliEnvelope(command, stdout, failed) {
  let value;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw new Error("The desktop driver did not return JSON.");
  }
  if (
    value?.version !== "2.7" ||
    value.command !== command ||
    value.ok !== !failed ||
    (value.ok ? !Object.hasOwn(value, "data") : typeof value.error?.code !== "string")
  ) {
    throw new Error("The desktop driver returned an unexpected response.");
  }
  return value;
}

export function desktopDirectory() {
  lifetime.signal.throwIfAborted();
  stateRoot ??= mkdtemp(join(tmpdir(), "armetiq-agent-desktop-"));
  return stateRoot;
}

async function execute(binary, args, signal, stdin) {
  signal.throwIfAborted();
  const root = await desktopDirectory();
  signal.throwIfAborted();
  const { error, stdout, inputFailed } = await runChild(binary, args, stdin, root, signal);
  signal.throwIfAborted();
  if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    throw new Error("Desktop driver output exceeded 8 MiB.");
  }
  if (error?.killed) throw new Error("The desktop driver did not finish in time.");
  if (error && (error.signal || error.code !== 1)) throw new Error("ARMETIQ could not run the desktop driver.");
  if (!error && inputFailed) throw new Error("ARMETIQ could not write text to the desktop driver.");
  // The pinned CLI emits the same JSON envelope for expected failures, then exits with code 1.
  return cliEnvelope(args[0], stdout, Boolean(error));
}

export async function runDesktop(args, signal, stdin) {
  if (!allowedArgs(args, stdin)) throw new Error("Unsupported desktop driver command or arguments.");
  const requestSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  requestSignal.throwIfAborted();
  const pending = execute(executablePath(), args.slice(), requestSignal, stdin);
  active.add(pending);
  try {
    return await pending;
  } finally {
    active.delete(pending);
  }
}

async function cleanup() {
  lifetime.abort();
  await Promise.allSettled(active);
  const root = await stateRoot?.catch(() => undefined);
  if (root) await rm(root, { force: true, recursive: true, maxRetries: 3 });
}

export function closeDesktop() {
  closing ??= cleanup();
  return closing;
}
