import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, win32 } from "node:path";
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

function runPowerShell(script, signal) {
  const powershell = win32.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return run(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], signal);
}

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
  return JSON.parse(await runPowerShell(script, signal));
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

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const maxAncestors = 16;

async function windowsAncestry(pid, limit, signal) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $processId = ${pid}
    $rows = for ($i = 0; $i -lt ${limit} -and $processId -gt 0; $i++) {
      try {
        $p = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $processId" -Property ProcessId,ParentProcessId,CreationDate,WorkingSetSize,UserModeTime,KernelModeTime
      } catch { break }
      if ($null -eq $p.CreationDate) { break }
      $row = @{ pid = $p.ProcessId; start = $p.CreationDate.ToUniversalTime().Ticks.ToString() }
      if ($i -eq 0) {
        if ($null -ne $p.WorkingSetSize) { $row.residentMemoryBytes = $p.WorkingSetSize }
        if ($null -ne $p.UserModeTime -and $null -ne $p.KernelModeTime) {
          $row.cpuTimeMs = [Math]::Floor(($p.UserModeTime + $p.KernelModeTime) / 10000)
        }
      }
      $row
      $processId = $p.ParentProcessId
    }
    ConvertTo-Json -InputObject @($rows) -Compress
  `;
  return JSON.parse(await runPowerShell(script, signal));
}

const procText = (path, signal) => readFile(`/proc/${path}`, { encoding: "utf8", signal });

async function linuxAncestry(pid, limit, signal) {
  const bootId = (await procText("sys/kernel/random/boot_id", signal)).trim();
  if (!uuid.test(bootId)) return [];
  const rows = [];
  for (let i = 0; i < limit && inRange(pid, maxPid); i++) {
    // comm can contain whitespace and parentheses. The fields after its last ')' are fixed.
    const stat = await procText(`${pid}/stat`, signal).catch(() => "");
    if (!stat) break;
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const ticks = fields[19];
    if (!/^\d+$/u.test(ticks ?? "")) break;
    rows.push({ pid, start: `${bootId}:${ticks}` });
    pid = Number(fields[1]);
  }
  return rows;
}

function ancestry(pid, limit, signal) {
  return process.platform === "win32" ? windowsAncestry(pid, limit, signal) : linuxAncestry(pid, limit, signal);
}

async function registerOwner(dir, conversationId) {
  await mkdir(dir, { mode: 0o700, recursive: true });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) return false;
  const [engine] = await ancestry(process.pid, 1);
  if (!engine) return false;
  const path = join(dir, String(process.pid));
  const pending = join(dir, `${process.pid}-${randomUUID()}`);
  try {
    await writeFile(pending, `${engine.start} ${conversationId}`, { mode: 0o600, flag: "wx" });
    await rename(pending, path);
  } finally {
    await rm(pending, { force: true });
  }
  process.once("exit", () => {
    try { rmSync(path, { force: true }); } catch { /* Start identity still prevents reuse. */ }
  });
  return true;
}

async function readOwner(dir, pid, start, signal) {
  const path = join(dir, String(pid));
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== start.length + 37) return undefined;
    const [identity, id] = (await readFile(path, { encoding: "utf8", signal })).split(" ");
    if (identity === start && uuid.test(id ?? "")) return id;
  } catch {
    // Engines can exit and remove the marker during the query.
  }
  return undefined;
}

async function linuxUsage(pid, signal) {
  const [status, schedstat] = await Promise.all([
    procText(`${pid}/status`, signal).catch(() => ""),
    procText(`${pid}/schedstat`, signal).catch(() => ""),
  ]);
  const rss = status.match(/^VmRSS:\s+(\d+) kB$/mu)?.[1];
  const cpu = schedstat.match(/^(\d+) /u)?.[1];
  return { residentMemoryBytes: Number(rss) * 1024, cpuTimeMs: Math.floor(Number(cpu) / 1e6) };
}

async function findOwnership(dir, pid, signal) {
  if (signal?.aborted) return undefined;
  const rows = await ancestry(pid, maxAncestors, signal);
  const target = rows[0];
  let childStart;
  for (const row of rows) {
    if (!inRange(row.pid, maxPid)) break;
    const started = BigInt(row.start.split(":").at(-1));
    // A now-reused parent PID can be newer than its supposed child.
    if (childStart !== undefined && started > childStart) break;
    childStart = started;
    const conversationId = await readOwner(dir, row.pid, row.start, signal);
    if (!conversationId) continue;
    const { residentMemoryBytes, cpuTimeMs } = process.platform === "linux" ? await linuxUsage(pid, signal) : target;
    const [current] = await ancestry(pid, 1, signal);
    if (current?.start !== target.start || signal?.aborted) return undefined;
    const owner = { conversationId };
    if (Number.isSafeInteger(residentMemoryBytes) && residentMemoryBytes >= 0) owner.residentMemoryBytes = residentMemoryBytes;
    if (Number.isSafeInteger(cpuTimeMs) && cpuTimeMs >= 0) owner.cpuTimeMs = cpuTimeMs;
    return owner;
  }
  return undefined;
}

function result(target, observation, owner) {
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
  if (owner) {
    const { conversationId, residentMemoryBytes, cpuTimeMs } = owner;
    details.armetiq = owner;
    text += ` ARMETIQ conversation (local attribution): ${conversationId}.`;
    if (residentMemoryBytes !== undefined) text += ` Resident memory: ${residentMemoryBytes} bytes.`;
    if (cpuTimeMs !== undefined) text += ` CPU time: ${cpuTimeMs} ms.`;
  }
  return { content: [{ type: "text", text }], details };
}

export function registerProcessStatus(pi) {
  const dir = process.env.ARMETIQ_PROCESS_OWNERS_DIR;
  const conversationId = process.env.ARMETIQ_CONVERSATION_ID ?? basename(process.env.ARMETIQ_SESSION_DIR ?? "");
  const registered = dir && isAbsolute(dir) && uuid.test(conversationId) &&
    ["win32", "linux"].includes(process.platform) && registerOwner(dir, conversationId).catch(() => false);
  pi.registerTool({
    name: "process_status",
    exposure: exposure("process_status"),
    label: "Local process status",
    description: "Read-only lookup of one local PID or one local TCP listening port. Supply exactly one of pid or port. Reports status, process name, and PID when available. May include local ARMETIQ conversation attribution and resource usage. Does not connect to a port, show command lines, or change any process.",
    promptSnippet: "Check one local process ID or find the owner of one listening TCP port",
    parameters,
    async execute(_id, input, signal) {
      const target = readTarget(input);
      const observation = await observe(target, signal);
      const pid = target.pid ?? observation.pid;
      const owner = (observation.state === "running" || observation.state === "listening") &&
        inRange(pid, maxPid) && !signal?.aborted && await registered
        ? await findOwnership(dir, pid, signal).catch(() => undefined)
        : undefined;
      return result(target, signal?.aborted ? { state: "cancelled" } : observation, owner);
    },
  });
}
