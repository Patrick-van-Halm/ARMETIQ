// ARMETIQ server. Runs on the remote machine inside the Pi engine's Bun runtime (BUN_BE_BUN=1).
// The host sends this source as the first stdin line; `rest` holds whatever followed it.
// Every frame is one JSON line. Host requests {id, m, p} get {id, r} or {id, e}.
// Channels carry {c, d} for one line, {c, end} to close input, and {c, x} when they end.
// Remote processes started by the host are channels; so are tunnels, which remote programs
// open through a Unix socket to reach Windows (the credential vault and local MCP servers).
/* global rest -- the loader in remote_server/connection.rs passes the remaining input */
const { spawn, spawnSync } = require("node:child_process");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } = require("node:fs");
const net = require("node:net");
const { homedir } = require("node:os");
const { dirname, join } = require("node:path");

// Processes started here must run as themselves, not as Bun.
delete process.env.BUN_BE_BUN;

// `wsl --exec` and SSH commands skip the user's interactive shell setup (most .bashrc files return
// early when not interactive), so tools from nvm, conda and the like are missing.
// Adopt the environment an interactive login shell builds, as a terminal would.
function loadShellEnvironment() {
  const mark = randomBytes(8).toString("hex");
  const { stdout } = spawnSync(process.env.SHELL || "/bin/sh", ["-lic", `printf %s ${mark}; env -0; printf %s ${mark}`], {
    stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", timeout: 10_000, maxBuffer: 4 * 1024 * 1024,
  });
  const parts = stdout?.split(mark);
  if (parts?.length !== 3) return;
  const keep = new Set(["HOME", "PWD", "OLDPWD", "SHLVL", "_"]);
  for (const entry of parts[1].split("\0")) {
    const split = entry.indexOf("=");
    if (split > 0 && !keep.has(entry.slice(0, split))) process.env[entry.slice(0, split)] = entry.slice(split + 1);
  }
}
loadShellEnvironment();
const base = join(homedir(), ".armetiq-server");
// ARMETIQ supplies the engine's settings, skills and keys. The remote user's own Pi setup
// stays separate, and its package checks would otherwise delay every engine start.
process.env.PI_CODING_AGENT_DIR = join(base, "agent");
process.env.ARMETIQ_LSP_TOOLS_DIR = join(base, "language-servers");
mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true, mode: 0o700 });

const channels = new Map();
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
let nextTunnel = 1;

function eachLine(stream, initial, handle, finish) {
  let buffer = initial;
  const drain = () => {
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      handle(line);
    }
  };
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    drain();
  });
  stream.on("end", () => {
    if (buffer) handle(buffer);
    buffer = "";
    finish?.();
  });
  drain();
}

// Connects a remote program's stdio to a Windows program through this server.
function bridge() {
  const net = require("node:net");
  const [kind, id] = process.argv.slice(2);
  const socket = net.createConnection(process.env.ARMETIQ_SERVER_SOCKET);
  socket.on("error", () => process.exit(1));
  socket.on("connect", () => {
    const hello = { token: process.env.ARMETIQ_SERVER_TOKEN, kind, id };
    socket.write(`${JSON.stringify(hello)}\n`);
    process.stdin.pipe(socket);
    socket.pipe(process.stdout, { end: false });
  });
  socket.on("close", () => process.stdout.write("", () => process.exit(0)));
}

const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

// Each server gets a private folder; folders of servers that are gone are removed.
const runs = join(base, "run");
mkdirSync(runs, { recursive: true, mode: 0o700 });
chmodSync(runs, 0o700);
for (const name of readdirSync(runs)) {
  if (/^\d+$/.test(name) && !alive(Number(name))) rmSync(join(runs, name), { recursive: true, force: true });
}
const run = join(runs, String(process.pid));
rmSync(run, { recursive: true, force: true });
mkdirSync(run, { mode: 0o700 });
// Files the host copies here: per-server uploads, and session folders it mirrors back.
const roots = { files: join(run, "files"), sessions: join(base, "sessions") };
mkdirSync(roots.files, { mode: 0o700 });
mkdirSync(roots.sessions, { recursive: true, mode: 0o700 });
chmodSync(roots.sessions, 0o700);

function inRoot(root, path) {
  const dir = Object.hasOwn(roots, root) ? roots[root] : undefined;
  const parts = typeof path === "string" ? path.split("/") : [];
  if (!dir || !parts.length || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid remote file path.");
  }
  return join(dir, ...parts);
}

const CHUNK = 1024 * 1024;
const EXEC_LIMIT = 16 * 1024 * 1024;

// A path under a workspace folder, after links; anything outside it is refused.
function inWorkspace(root, path) {
  const base = realpathSync(root);
  const target = realpathSync(join(base, ...(path ? path.split("/") : [])));
  if (target !== base && !target.startsWith(base === "/" ? "/" : `${base}/`)) {
    throw new Error("Only paths inside the workspace can be opened.");
  }
  return target;
}

// Runs a short command for the host and returns its exit code and output.
function exec({ command, args = [], cwd }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: cwd || homedir(), env: { ...env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    const err = [];
    let size = 0;
    const take = (list) => (chunk) => {
      size += chunk.length;
      if (size > EXEC_LIMIT) child.kill();
      else list.push(chunk);
    };
    child.stdout.on("data", take(out));
    child.stderr.on("data", take(err));
    child.once("error", (error) => reject(new Error(`Could not start ${command} (${error.code ?? error.message}).`)));
    child.on("close", (code) => {
      if (size > EXEC_LIMIT) return reject(new Error(`${command} returned more output than ARMETIQ can read.`));
      resolve({ code, stdout: Buffer.concat(out).toString("base64"), stderr: Buffer.concat(err).toString("base64") });
    });
  });
}

// Polls a session folder and sends changed files to the host as {c, f: {path, offset, data}}.
// Files that only grew send the new bytes; others are sent whole.
function mirror(channel, dir) {
  const seen = new Map();
  const check = (name, report) => {
    const path = join(dir, name);
    let stat;
    let data;
    try {
      stat = lstatSync(path);
      const known = seen.get(name);
      if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return;
      data = readFileSync(path);
    } catch {
      return;
    }
    const known = seen.get(name);
    const appended =
      known?.size > 0 &&
      data.length >= known.size &&
      data.subarray(known.size - known.tail.length, known.size).equals(known.tail);
    seen.set(name, { size: data.length, mtimeMs: stat.mtimeMs, tail: Buffer.from(data.subarray(Math.max(0, data.length - 64))) });
    if (!report) return;
    let offset = appended ? known.size : 0;
    do {
      const part = data.subarray(offset, offset + CHUNK);
      send({ c: channel, f: { path: name, offset, data: part.toString("base64") } });
      offset += part.length;
    } while (offset < data.length);
  };
  const scan = (report, rel = "") => {
    let entries;
    try {
      entries = readdirSync(rel ? join(dir, rel) : dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) scan(report, name);
      else if (entry.isFile()) check(name, report);
    }
  };
  // The host uploaded the starting files, so only later changes are sent.
  scan(false);
  const timer = setInterval(() => scan(true), 400);
  return () => {
    clearInterval(timer);
    scan(true);
  };
}

const token = randomBytes(32).toString("hex");
const socketPath = join(run, "s");
const bridgeFile = join(run, "bridge.js");
const vaultFile = join(run, "vault");
writeFileSync(bridgeFile, `(${bridge})();\n`, { mode: 0o600 });
// Pi calls the credential vault as one program, so the shim supplies the tunnel details.
writeFileSync(
  vaultFile,
  `#!/bin/sh\nexport ARMETIQ_SERVER_SOCKET=${quote(socketPath)} ARMETIQ_SERVER_TOKEN=${token} BUN_BE_BUN=1\nexec ${quote(process.execPath)} ${quote(bridgeFile)} vault\n`,
  { mode: 0o700 },
);

const tokenBytes = Buffer.from(token);
// Half-open: a program that finished sending still waits for the Windows program's answer.
const tunnels = net.createServer({ allowHalfOpen: true }, (socket) => {
  let channel;
  eachLine(
    socket,
    "",
    (line) => {
      if (channel) return send({ c: channel, d: line });
      let hello;
      try {
        hello = JSON.parse(line);
      } catch {
        return socket.destroy();
      }
      const given = Buffer.from(String(hello?.token ?? ""));
      if (given.length !== tokenBytes.length || !timingSafeEqual(given, tokenBytes)) return socket.destroy();
      channel = `t/${nextTunnel++}`;
      channels.set(channel, {
        write: (data) => socket.write(`${data}\n`),
        end: () => socket.end(),
        stop: () => socket.end(),
      });
      send({ c: channel, open: { kind: String(hello.kind ?? ""), id: String(hello.id ?? "") } });
    },
    () => {
      if (channel) send({ c: channel, end: true });
    },
  );
  socket.on("error", () => socket.destroy());
  socket.on("close", () => {
    if (channel) channels.delete(channel);
  });
});
tunnels.listen(socketPath);

// Stderr is discarded: provider and extension errors can contain secrets.
// `mirror` names a session folder to send back while the process runs; it and the `cleanup`
// paths are removed when the process ends.
function start({ channel, command, args = [], cwd, env = {}, mirror: mirrored, cleanup = [] }) {
  if (typeof channel !== "string" || !channel || channels.has(channel)) {
    throw new Error("This process channel is already in use.");
  }
  if (typeof command !== "string" || !command) throw new Error("Choose a program to run.");
  const mirrorDir = mirrored ? inRoot("sessions", mirrored) : undefined;
  const removals = [...(mirrorDir ? [mirrorDir] : []), ...cleanup.map(({ root, path }) => inRoot(root, path))];
  const tidy = () => {
    for (const path of removals) rmSync(path, { recursive: true, force: true });
    // Drop the checkout's folder once its last session is gone.
    if (!mirrorDir) return;
    try {
      rmdirSync(dirname(mirrorDir));
    } catch {
      // Other sessions of this checkout are still open.
    }
  };
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: cwd || homedir(),
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "ignore"],
    });
    const entry = {
      write: (data) => child.stdin.write(`${data}\n`),
      end: () => child.stdin.end(),
      stop: () => child.kill(),
    };
    channels.set(channel, entry);
    const stopMirror = mirrorDir ? mirror(channel, mirrorDir) : undefined;
    child.once("error", (error) => {
      channels.delete(channel);
      stopMirror?.();
      tidy();
      reject(new Error(`Could not start ${command} (${error.code ?? error.message}).`));
    });
    child.once("spawn", () => resolve({ pid: child.pid }));
    child.stdin.on("error", () => child.kill());
    eachLine(child.stdout, "", (line) => send({ c: channel, d: line }));
    child.on("close", (code) => {
      if (channels.get(channel) === entry) channels.delete(channel);
      // The last changes reach the host before the exit does.
      stopMirror?.();
      tidy();
      send({ c: channel, x: code ?? null });
    });
  });
}

const methods = {
  hello: () => ({
    runtime: process.versions.bun,
    engine: process.execPath,
    home: homedir(),
    bridge: bridgeFile,
    socket: socketPath,
    token,
    vault: vaultFile,
    files: roots.files,
    sessions: roots.sessions,
  }),
  spawn: start,
  // Writes files under a root; `append` continues a file sent in several parts.
  put: ({ root, files }) => {
    for (const file of files) {
      const path = inRoot(root, file.path);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, Buffer.from(file.data, "base64"), { mode: file.mode ?? 0o600, flag: file.append ? "a" : "w" });
    }
    return {};
  },
  exec,
  // Workspace folders: entries without .git, following links like the local file tree.
  ls: ({ root, path }) => {
    const dir = inWorkspace(root, path);
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.name !== ".git")
      .map((entry) => {
        let isDir = entry.isDirectory();
        if (entry.isSymbolicLink()) {
          try {
            isDir = statSync(join(dir, entry.name)).isDirectory();
          } catch {
            isDir = false;
          }
        }
        return { name: entry.name, dir: isDir };
      });
  },
  // The start of a workspace file, or null when it doesn't exist.
  read: ({ root, path, limit }) => {
    let file;
    try {
      file = inWorkspace(root, path);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    const notFile = "Only regular files can be opened.";
    if (!statSync(file).isFile()) throw new Error(notFile);
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) throw new Error(notFile);
      const { size } = stat;
      const data = Buffer.alloc(Math.min(size, limit));
      const read = readSync(fd, data, 0, data.length, 0);
      return { size, data: data.subarray(0, read).toString("base64") };
    } finally {
      closeSync(fd);
    }
  },
  remove: ({ root, path }) => {
    rmSync(inRoot(root, path), { recursive: true, force: true });
    return {};
  },
  kill: ({ channel }) => {
    channels.get(channel)?.stop();
    return {};
  },
};

async function handle(frame) {
  if (typeof frame.c === "string") {
    const entry = channels.get(frame.c);
    if (typeof frame.d === "string") entry?.write(frame.d);
    else if (frame.end) entry?.end();
    else if ("x" in frame) entry?.stop();
    return;
  }
  try {
    const method = Object.hasOwn(methods, frame.m) ? methods[frame.m] : undefined;
    if (!method) throw new Error(`Unknown ARMETIQ server request: ${frame.m}`);
    send({ id: frame.id, r: await method(frame.p ?? {}) });
  } catch (error) {
    send({ id: frame.id, e: error instanceof Error ? error.message : String(error) });
  }
}

// The host closing the connection ends every session and tunnel it started.
function shutdown() {
  for (const entry of channels.values()) entry.stop();
  tunnels.close();
  rmSync(run, { recursive: true, force: true });
  process.exit(0);
}

eachLine(
  process.stdin,
  rest,
  (line) => {
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      shutdown();
    }
    void handle(frame);
  },
  shutdown,
);
