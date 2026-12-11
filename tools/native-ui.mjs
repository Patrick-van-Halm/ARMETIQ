import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const devUrl = (devPort) => `http://127.0.0.1:${devPort}`;
const appOrigins = (devPort) => new Set([devUrl(devPort), "http://tauri.localhost", "https://tauri.localhost"]);
const ATTACH_MS = 4_000;

function integer(value, option, max) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < 1 || number > max) {
    throw new Error(`${option} must be an integer from 1 to ${max}.`);
  }
  return number;
}

async function discover(endpoint, route, signal) {
  const response = await fetch(`${endpoint}${route}`, { redirect: "error", signal });
  if (!response.ok) throw new Error(`${route} returned HTTP ${response.status}`);
  return response.json();
}

function socketUrl(endpoint, advertised, kind) {
  const url = new URL(advertised);
  const path = new RegExp(`^/devtools/${kind}/[A-Za-z0-9_-]+$`);
  if (url.origin !== endpoint.replace(/^http:/, "ws:") || !path.test(url.pathname) ||
    url.username || url.password || url.search || url.hash) {
    throw new Error(`Unexpected ${kind} WebSocket URL from local CDP discovery.`);
  }
  return url.href;
}

async function requestCdp(url, method, params, signal) {
  signal.throwIfAborted();
  const socket = new WebSocket(url);
  let onAbort;
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      socket.addEventListener("error", () => reject(new Error("Could not connect to the target WebSocket.")));
      socket.addEventListener("close", () => reject(new Error("The target WebSocket closed before responding.")));
      socket.addEventListener("open", () => {
        socket.send(JSON.stringify({ id: 1, method, params }));
      });
      socket.addEventListener("message", (event) => {
        try {
          const response = JSON.parse(event.data);
          if (response.id !== 1) return;
          if (response.error) reject(new Error(`${method}: ${response.error.message}`));
          else resolve(response.result);
        } catch (error) {
          reject(error);
        }
      });
    });
  } finally {
    signal.removeEventListener("abort", onAbort);
    socket.close();
  }
}

async function isNativeWindow(url, signal) {
  const response = await requestCdp(url, "Runtime.evaluate", {
    expression: 'typeof window.__TAURI_INTERNALS__?.invoke === "function" && window.__TAURI_INTERNALS__.metadata?.currentWindow?.label === "main"',
    returnByValue: true,
  }, signal);
  return response?.result?.value === true;
}

const controlRoles = new Set([
  "button", "checkbox", "combobox", "link", "menuitem", "menuitemcheckbox", "menuitemradio",
  "radio", "searchbox", "slider", "spinbutton", "switch", "tab", "textbox", "toggleButton",
]);

export async function inspectNativeUi({ targetUrl, targetWebSocket }, signal) {
  const deadline = AbortSignal.timeout(2_000);
  const { nodes } = await requestCdp(targetWebSocket, "Accessibility.getFullAXTree", {},
    signal ? AbortSignal.any([signal, deadline]) : deadline);
  const headings = [];
  const controls = [];
  let title = "";
  for (const node of nodes) {
    if (node.ignored) continue;
    const role = node.role?.value;
    const name = node.name?.value?.trim().slice(0, 120) ?? "";
    if (role === "RootWebArea" && !title) title = name;
    if (role === "heading" && name) headings.push(name);
    if (controlRoles.has(role)) controls.push({ role, name });
  }
  return { title, path: new URL(targetUrl).pathname, headings: headings.slice(0, 8), controls: controls.slice(0, 24) };
}

async function checkWithDiagnostics(runCheck, connection, signal) {
  signal.throwIfAborted();
  try {
    const result = await runCheck(connection, signal);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (error?.name === "TimeoutError" && !signal.aborted) {
      try {
        const screen = await inspectNativeUi(connection, signal);
        console.error(`ARMETIQ screen after UI timeout: ${JSON.stringify(screen)}`);
      } catch (inspectionError) {
        console.error(`Could not inspect ARMETIQ after UI timeout: ${inspectionError.message}`);
      }
    }
    throw error;
  }
}

async function probe(endpoint, origins, signal) {
  let version;
  try {
    version = await discover(endpoint, "/json/version", signal);
  } catch (error) {
    if (error.cause?.code === "ECONNREFUSED") return null;
    throw error;
  }
  const browserWebSocket = socketUrl(endpoint, version.webSocketDebuggerUrl, "browser");
  const targets = await discover(endpoint, "/json/list", signal);
  const matches = [];
  for (const target of targets) {
    if (target.type !== "page" || target.title !== "ARMETIQ" ||
      !origins.has(URL.parse(target.url)?.origin)) continue;
    const targetWebSocket = socketUrl(endpoint, target.webSocketDebuggerUrl, "page");
    if (await isNativeWindow(targetWebSocket, signal)) matches.push({ target, targetWebSocket });
  }
  if (matches.length !== 1) {
    throw new Error(matches.length ? "Multiple ARMETIQ native targets found." : "No ARMETIQ native target found (a web preview does not qualify).");
  }
  const [{ target, targetWebSocket }] = matches;
  return { endpoint, browser: version.Browser, browserWebSocket, targetUrl: target.url, targetWebSocket };
}

async function waitForEndpoint(endpoint, origins, timeout, signal, processError) {
  const deadline = AbortSignal.timeout(timeout);
  const waitSignal = AbortSignal.any([signal, deadline]);
  let detail = "No listener";
  do {
    signal.throwIfAborted();
    if (processError?.()) throw new Error(processError());
    try {
      const result = await probe(endpoint, origins, AbortSignal.any([waitSignal, AbortSignal.timeout(1_000)]));
      if (result || !processError) return result;
      detail = "No listener";
    } catch (error) {
      detail = error.message;
    }
    await sleep(200, undefined, { signal: waitSignal }).catch((error) => {
      if (error.name !== "AbortError") throw error;
    });
  } while (!waitSignal.aborted);
  signal.throwIfAborted();
  throw new Error(`${endpoint} did not expose one ARMETIQ native window within ${timeout} ms: ${detail}. Close or reconfigure an unrelated listener, or choose another --port.`);
}

const RELAY = `const { spawn } = require("node:child_process");
const [log, command, ...args] = process.argv.slice(1);
const fd = require("node:fs").openSync(log, "w");
spawn(command, args, { stdio: ["ignore", fd, fd] }).on("error", () => process.exit(1)).on("exit", (code) => process.exit(code ?? 1));`;

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function launch(port, devPort) {
  const cli = fileURLToPath(import.meta.resolve("@tauri-apps/cli/tauri.js"));
  const scratch = mkdtempSync(join(tmpdir(), "armetiq-native-ui-"));
  const log = join(scratch, "dev.log");
  const profile = join(scratch, "webview2");
  const tauri = [process.execPath, cli, "dev", "--no-watch", "--config", JSON.stringify({ build: { devUrl: devUrl(devPort) } })];
  // A process without a console makes every console child (npm, cargo, Vite) open its own visible window.
  // A headless conhost gives the whole tree one invisible console; the relay writes the tree's output to the log.
  // aislop-ignore-next-line security/shell-injection -- Runs the Windows console host without a shell; argv is this Node binary, a fixed relay and the installed Tauri CLI.
  const child = spawn("conhost.exe", ["--headless", process.execPath, "-e", RELAY, log, ...tauri], {
    cwd: repo,
    windowsHide: true,
    // conhost ends the session when its input closes, so keep stdin open until stop().
    stdio: ["pipe", "ignore", "ignore"],
    env: {
      ...process.env,
      ARMETIQ_DEV_PORT: String(devPort),
      // A running instance locks target/debug/armetiq.exe, so parallel launches build elsewhere.
      ...(devPort !== 1420 && { CARGO_TARGET_DIR: join(repo, "src-tauri", "target", `dev-port-${devPort}`) }),
      // Keep rendering while the window sits minimized behind the user's work.
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port} --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion`,
      ARMETIQ_BACKGROUND_WINDOW: "1",
      WEBVIEW2_USER_DATA_FOLDER: profile,
    },
  });
  let failure;
  const exited = new Promise((resolve) => {
    child.once("error", (error) => {
      failure = `Could not launch Tauri dev: ${error.message}`;
      resolve();
    });
    child.once("exit", (code, signal) => {
      failure = `Tauri dev exited (${signal ?? code})`;
      resolve();
    });
  });
  return {
    log,
    exited,
    failure: () => failure,
    async stop() {
      if (!failure && child.pid) {
        const result = spawnSync("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], {
          timeout: 30_000,
          windowsHide: true,
          encoding: "utf8",
        });
        // A child that exits mid-kill makes taskkill fail even though the tree is gone.
        if (result.status !== 0 && result.error?.code !== "ESRCH" && isRunning(child.pid)) {
          throw new Error(`Could not stop the dev process tree (PID ${child.pid}). Check it before retrying: ${result.error?.message ?? result.stderr.trim()}`);
        }
      }
      try {
        await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
      } catch (error) {
        console.error(`Could not remove the temporary WebView2 profile at ${profile}: ${error.message}`);
      }
    },
  };
}

export async function withNativeUi(runCheck, { port: requestedPort = 9222, devPort: requestedDevPort = "1420", startupMs = 120_000, attachOnly = false } = {}) {
  if (process.platform !== "win32") throw new Error("Run this helper in Windows with Node.js 24 and WebView2.");
  const port = integer(requestedPort, "--port", 65_535);
  const startup = integer(startupMs, "--startup-ms", 600_000);
  const devPort = integer(requestedDevPort, "--dev-port", 65_535);
  if (port === devPort) throw new Error(`Choose a CDP port other than ${devPort}, which serves the dev frontend.`);
  const origins = appOrigins(devPort);
  const endpoint = `http://127.0.0.1:${port}`;
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    const existing = await waitForEndpoint(endpoint, origins, ATTACH_MS, stop.signal);
    stop.signal.throwIfAborted();
    if (existing) return await checkWithDiagnostics(runCheck, { ...existing, source: "existing" }, stop.signal);
    if (attachOnly) {
      throw new Error(`No listener at ${endpoint}. Start the dev app with this helper or pass the CDP --port of a trusted local ARMETIQ instance.`);
    }
    const dev = launch(port, devPort);
    console.error(`Starting ARMETIQ once; dev log: ${dev.log}`);
    try {
      const connection = await waitForEndpoint(endpoint, origins, startup, stop.signal, dev.failure).catch((error) => {
        if (stop.signal.aborted) throw error;
        throw new Error(`${error.message}\nRead ${dev.log} for build errors or port conflicts. For a cold build, retry with a larger --startup-ms.`, { cause: error });
      });
      return await Promise.race([
        checkWithDiagnostics(runCheck, { ...connection, source: "launched" }, stop.signal),
        dev.exited.then(() => {
          stop.signal.throwIfAborted();
          throw new Error(`${dev.failure()}. Read ${dev.log}.`);
        }),
      ]);
    } finally {
      await dev.stop();
    }
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean", short: "h" },
    port: { type: "string" },
    "dev-port": { type: "string" },
    "startup-ms": { type: "string" },
    "attach-only": { type: "boolean" },
    inspect: { type: "boolean" },
  } });
  if (values.help) {
    console.log("Usage: node tools/native-ui.mjs [--port 9222] [--dev-port 1420] [--attach-only | --inspect] [--startup-ms 120000]");
    return;
  }
  await withNativeUi(async (connection, signal) => {
    if (values.inspect) {
      console.log(JSON.stringify(await inspectNativeUi(connection, signal), null, 2));
      return;
    }
    console.log(JSON.stringify(connection));
    if (connection.source === "existing" || signal.aborted) return;
    console.error("Use this endpoint for the flow and resize checks. Press Ctrl+C here when finished.");
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
  }, { port: values.port, devPort: values["dev-port"], startupMs: values["startup-ms"], attachOnly: values.inspect || values["attach-only"] });
}

if (import.meta.main ?? (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))) {
  main().catch((error) => {
    if (error?.name === "AbortError") return;
    console.error(error.message);
    process.exitCode = 1;
  });
}
