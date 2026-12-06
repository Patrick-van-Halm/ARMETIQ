import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, win32 } from "node:path";
import { promisify } from "node:util";

import { exposure } from "./tool-exposure.js";

const exec = promisify(execFile);
const maxPid = 2_147_483_647;
const maxPort = 65_535;

const parameters = {
  type: "object",
  additionalProperties: false,
  properties: {
    pid: { type: "integer", minimum: 1, maximum: maxPid, description: "One local process ID." },
    port: { type: "integer", minimum: 1, maximum: maxPort, description: "One local TCP port in listening state." },
  },
};

function inRange(value, max) {
  return Number.isInteger(value) && value >= 1 && value <= max;
}

function readTarget(input) {
  if (input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length === 1) {
    if (Object.hasOwn(input, "pid") && inRange(input.pid, maxPid)) return { pid: input.pid };
    if (Object.hasOwn(input, "port") && inRange(input.port, maxPort)) return { port: input.port };
  }
  throw new Error("Provide exactly one positive process ID (pid) or one TCP port (1–65535).");
}

async function run(file, args, signal) {
  const { stdout } = await exec(file, args, {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    maxBuffer: 16_384,
    signal,
    timeout: 10_000,
    windowsHide: true,
  });
  return stdout.trim();
}

function failure(error, signal) {
  if (signal?.aborted) return { state: "cancelled" };
  if (error?.code === "EACCES" || error?.code === "EPERM") return { state: "access_denied" };
  return { state: "unavailable" };
}

const windowsPrelude = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
function Find-Name([int]$processId) {
  $process = [Diagnostics.Process]::GetProcessById($processId)
  try { $process.ProcessName } catch { return $null } finally { $process.Dispose() }
}
`;

async function windowsStatus(target, signal) {
  if (!process.env.SystemRoot) return { state: "unavailable" };
  const lookup = target.pid !== undefined
    ? `
    try {
      $result = @{ state = 'running'; name = Find-Name ${target.pid} }
    } catch [ArgumentException] {
      $result = @{ state = 'no_such_pid' }
    }
    `
    : `
    Import-Module (Join-Path $PSHOME 'Modules/NetTCPIP/NetTCPIP.psd1')
    $listener = Get-NetTCPConnection | Where-Object { $_.State -eq 'Listen' -and $_.LocalPort -eq ${target.port} } | Select-Object -First 1
    $result = @{ state = 'no_listener' }
    if ($null -ne $listener) {
      $result = @{ state = 'listening'; pid = $listener.OwningProcess }
      try { $result.name = Find-Name $listener.OwningProcess } catch { $result.name = $null }
    }
    `;
  // An unfiltered CIM query distinguishes no matching listener from the cmdlet's no-match error.
  const script = `${windowsPrelude}
    try { ${lookup} }
    catch {
      $state = if ($_.CategoryInfo.Category -eq 'PermissionDenied' -or $_.Exception.StatusCode -eq 'AccessDenied' -or $_.Exception.InnerException.NativeErrorCode -eq 5) {
        'access_denied'
      } else {
        'unavailable'
      }
      $result = @{ state = $state }
    }
    ConvertTo-Json -InputObject $result -Compress
  `;
  const powershell = win32.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return JSON.parse(await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], signal));
}

async function unixName(pid, signal) {
  try {
    return process.platform === "linux"
      ? (await readFile(`/proc/${pid}/comm`, { encoding: "utf8", signal })).trim()
      : basename(await run("/bin/ps", ["-p", String(pid), "-o", "comm="], signal));
  } catch {
    return undefined;
  }
}

async function unixPidStatus(pid, signal) {
  try {
    process.kill(pid, 0); // Check existence and permissions without delivering a signal.
  } catch (error) {
    return error.code === "ESRCH" ? { state: "no_such_pid" } : failure(error, signal);
  }
  return { state: "running", name: await unixName(pid, signal) };
}

async function linuxPortStatus(port, signal) {
  const args = ["-H", "-ltnp", `sport = :${port}`];
  let stdout;
  for (const executable of ["/usr/bin/ss", "/usr/sbin/ss", "/bin/ss"]) {
    try {
      stdout = await run(executable, args, signal);
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (stdout === undefined) return { state: "unsupported" };
  if (!stdout) return { state: "no_listener" };
  if (!/^LISTEN\s/u.test(stdout)) return { state: "unavailable" };
  // ss may see the socket without permission to identify its owner.
  const pid = Number(stdout.match(/,pid=(\d+),fd=\d+\)\)$/u)?.[1]);
  return inRange(pid, maxPid)
    ? { state: "listening", pid, name: await unixName(pid, signal) }
    : { state: "listening" };
}

async function observe(target, signal) {
  if (signal?.aborted) return { state: "cancelled" };
  try {
    let observation = { state: "unsupported" };
    if (process.platform === "win32") observation = await windowsStatus(target, signal);
    else if (target.pid !== undefined && ["linux", "darwin"].includes(process.platform)) {
      observation = await unixPidStatus(target.pid, signal);
    } else if (process.platform === "linux") {
      observation = await linuxPortStatus(target.port, signal);
    }
    return signal?.aborted ? { state: "cancelled" } : observation;
  } catch (error) {
    return failure(error, signal);
  }
}

function result(target, observation) {
  const { state } = observation;
  const details = { ...target, state };
  const name = typeof observation.name === "string"
    ? observation.name.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 120)
    : "";
  const subject = target.pid !== undefined ? `PID ${target.pid}` : `Local TCP port ${target.port}`;
  let text;
  switch (state) {
    case "running":
      text = `${subject} is running${name ? ` (${name})` : "; process name unavailable"}.`;
      break;
    case "no_such_pid":
      text = `No such process: ${subject}.`;
      break;
    case "listening": {
      const pid = observation.pid;
      if (inRange(pid, maxPid)) details.pid = pid;
      const owner = details.pid ? `PID ${details.pid}${name ? ` (${name})` : ", process name unavailable"}` : "owner unavailable";
      text = `${subject} is listening (${owner}).`;
      break;
    }
    case "no_listener":
      text = `No listener on ${subject.toLowerCase()}.`;
      break;
    case "access_denied":
      text = `${subject}: access denied.`;
      break;
    case "unsupported":
      text = `${subject}: this lookup is not supported on this host.`;
      break;
    case "cancelled":
      text = `${subject}: lookup cancelled.`;
      break;
    default:
      details.state = "unavailable";
      text = `${subject}: status unavailable.`;
  }
  if (name && (state === "running" || (state === "listening" && details.pid))) details.name = name;
  return { content: [{ type: "text", text }], details };
}

export function registerProcessStatus(pi) {
  pi.registerTool({
    name: "process_status",
    exposure: exposure("process_status"),
    label: "Local process status",
    description: "Read-only lookup of one local PID or one local TCP listening port. Supply exactly one of pid or port. Reports whether the process exists or the port has a listener, with the observed process name and PID when available. Does not connect to a port, show command lines, or change any process.",
    promptSnippet: "Check one local process ID or find the owner of one listening TCP port",
    parameters,
    async execute(_id, input, signal) {
      const target = readTarget(input);
      return result(target, await observe(target, signal));
    },
  });
}
