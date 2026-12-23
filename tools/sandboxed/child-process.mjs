// Load with --import inside the Windows AppContainer. The caller must set
// ARMETIQ_SANDBOX_STDIO_DIR to an existing private directory in the attempt.
// This transports finite output, not interactive pipes or IPC. Windows still
// enforces confinement; the polling/capture limits are not disk quotas.
import childProcess from "node:child_process";
import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, isAbsolute, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { promisify } from "node:util";

const nativeSpawn = childProcess.spawn;
const nativeSpawnSync = childProcess.spawnSync;
const defaultTimeout = 30_000;
const drainTimeout = 5_000;
const pollInterval = 20;
const outputLimit = 16 * 1024 * 1024;
const inputLimit = outputLimit;
const chunkSize = 64 * 1024;

function failure(message, code = "ERR_ARMETIQ_SANDBOX_STDIO") {
  return Object.assign(new Error(message), { code });
}

function unsupported(operation) {
  return () => { throw failure(`${operation} is not supported by sandboxed stdio; use spawn or spawnSync`); };
}

function captureTimeout(timeout) {
  const duration = timeout === undefined || timeout === 0 ? defaultTimeout : timeout;
  if (!Number.isInteger(duration) || duration < 1 || duration > 2_147_483_647) {
    throw new RangeError("timeout must be a nonnegative 32-bit integer");
  }
  return duration;
}

const isGit = (command) => /^git(?:\.exe)?$/i.test(basename(command));

function argumentsFor(command, args, options) {
  if (args != null && !Array.isArray(args)) {
    if (typeof args !== "object") throw new TypeError("Child process arguments must be an array");
    options = args;
    args = [];
  }
  const opts = { ...options, windowsHide: true };
  const scratch = process.env.ARMETIQ_SANDBOX_STDIO_DIR;
  // Git must stop before it tries to stat the inaccessible parent of a plain project.
  if (scratch && isAbsolute(scratch) && isGit(command)) {
    opts.env = { ...(opts.env ?? process.env), GIT_CEILING_DIRECTORIES: dirname(scratch).replaceAll("\\", "/") };
  }
  return [args ?? [], opts];
}

function slots(stdio) {
  if (Array.isArray(stdio) && stdio.length > 3) {
    throw failure("Sandboxed stdio supports only stdin, stdout and stderr (no IPC or extra handles)");
  }
  return [0, 1, 2].map((index) => {
    const slot = (Array.isArray(stdio) ? stdio[index] : stdio) ?? "pipe";
    if (slot === "pipe" || slot === "ignore" || slot === "inherit" || (Number.isInteger(slot) && slot >= 0)) {
      return slot;
    }
    throw failure(`Unsupported sandboxed stdio for descriptor ${index}`);
  });
}

function captureFiles(stdio, input) {
  const scratch = process.env.ARMETIQ_SANDBOX_STDIO_DIR;
  if (!scratch || !isAbsolute(scratch)) {
    throw failure("Set ARMETIQ_SANDBOX_STDIO_DIR to an absolute, private attempt directory");
  }
  const directory = mkdtempSync(join(scratch, "stdio-"));
  const childFds = [];
  const outputs = [];
  const disarm = () => {
    for (const fd of childFds.splice(0)) closeSync(fd);
  };
  const remove = () => {
    disarm();
    for (const { fd } of outputs.splice(0)) closeSync(fd);
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    const descriptors = stdio.map((slot, index) => {
      if (slot !== "pipe") return slot;
      const file = join(directory, String(index));
      if (index === 0) writeFileSync(file, input, { flag: "wx" });
      const fd = openSync(file, index === 0 ? "r" : "wx");
      childFds.push(fd);
      // A separate handle keeps positional reads off the child's write cursor.
      if (index !== 0) outputs.push({ index, fd: openSync(file, "r"), offset: 0 });
      return fd;
    });
    return { descriptors, outputs, disarm, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

function consume(output, length) {
  const buffer = Buffer.allocUnsafe(length);
  const count = readSync(output.fd, buffer, 0, length, output.offset);
  output.offset += count;
  return buffer.subarray(0, count);
}

function attachOutput(child, capture, limit) {
  let originalClose;
  let drainDeadline;
  let finished = false;
  let failed = false;
  const emit = child.emit;
  const outputs = capture.outputs;
  const finish = () => {
    if (!originalClose || finished || outputs.some(({ done }) => !done)) return;
    finished = true;
    clearInterval(timer);
    try {
      capture.remove();
    } catch (error) {
      emit.call(child, "error", error);
    } finally {
      emit.call(child, "close", ...originalClose);
    }
  };

  function fail(error) {
    if (failed) return;
    failed = true;
    if (!originalClose) child.kill();
    for (const { stream } of outputs) stream.destroy();
    emit.call(child, "error", error);
  }

  function poll() {
    if (failed || finished) return;
    try {
      for (const output of outputs) {
        const length = output.finalLength ?? fstatSync(output.fd).size;
        if (length > limit) throw failure("Sandboxed child exceeded its output capture limit", "ENOBUFS");
        if (output.done) continue;
        if (output.wants && output.offset < length) {
          const bytes = consume(output, Math.min(chunkSize, length - output.offset));
          if (bytes.length > 0) output.wants = output.stream.push(bytes);
        }
        if (originalClose && output.offset >= length) output.stream.push(null);
      }
      if (originalClose && Date.now() >= drainDeadline && outputs.some(({ done }) => !done)) {
        throw failure("Sandboxed child output was not drained before the close deadline", "ETIMEDOUT");
      }
    } catch (error) {
      fail(error);
    }
  }

  for (const output of outputs) {
    const stream = new Readable({ read() { output.wants = true; } });
    output.stream = stream;
    stream.once("close", () => {
      output.done = true;
      finish();
    });
    child.stdio[output.index] = stream;
    if (output.index === 1) child.stdout = stream;
    else child.stderr = stream;
  }

  const timer = setInterval(poll, pollInterval);
  timer.unref();
  child.emit = function (name, ...args) {
    if (name !== "close") return emit.call(this, name, ...args);
    originalClose = args;
    drainDeadline = Date.now() + drainTimeout;
    // Keep draining after the OS process handle closes. Until then, the timer
    // must not defeat ChildProcess.unref().
    timer.ref();
    try {
      for (const output of outputs) {
        output.finalLength = fstatSync(output.fd).size;
        // Match Node's behavior for completely untouched output streams.
        if (output.stream.readableFlowing === null && output.stream.listenerCount("readable") === 0) {
          output.stream.resume();
        }
      }
    } catch (error) {
      fail(error);
    }
    poll();
    finish();
    return true;
  };
  return child;
}

export function spawn(command, args, options) {
  const [argv, opts] = argumentsFor(command, args, options);
  const stdio = slots(opts.stdio);
  if (stdio[0] === "pipe") {
    throw failure('Async piped stdin is unsupported; set stdio[0] to "ignore", "inherit", or an open descriptor');
  }
  if (!stdio.includes("pipe")) return nativeSpawn(command, argv, opts);

  return spawnCaptured(command, argv, opts, stdio);
}

function spawnCaptured(command, argv, opts, stdio, input) {
  const timeout = captureTimeout(opts.timeout);
  const capture = captureFiles(stdio, input);
  let child;
  try {
    child = nativeSpawn(command, argv, { ...opts, timeout: 0, stdio: capture.descriptors });
  } catch (error) {
    capture.remove();
    throw error;
  }
  capture.disarm();
  // Node's native spawn timeout is cleared on exit, which is not emitted for ENOENT.
  const timer = setTimeout(() => {
    try {
      child.kill(opts.killSignal);
    } catch (error) {
      child.emit("error", error);
    }
  }, timeout).unref();
  child.once("exit", () => clearTimeout(timer));
  child.once("close", () => clearTimeout(timer));
  return attachOutput(child, capture, outputLimit);
}

function maxCaptureSize(maxBuffer = 1024 * 1024) {
  if (typeof maxBuffer !== "number" || Number.isNaN(maxBuffer) || maxBuffer < 0) {
    throw new TypeError("maxBuffer must be a nonnegative number");
  }
  return Math.min(Math.floor(maxBuffer), outputLimit);
}

export function execFile(command, args, options, callback) {
  if (typeof args === "function") {
    callback = args;
    args = undefined;
  }
  if (typeof options === "function") {
    callback = options;
    options = undefined;
  }
  if (callback != null && typeof callback !== "function") throw new TypeError("callback must be a function");
  const [argv, opts] = argumentsFor(command, args, options);
  if (opts.shell) throw failure("Sandboxed execFile does not support a shell");
  const limit = maxCaptureSize(opts.maxBuffer);
  const encoding = opts.encoding === undefined ? "utf8" : opts.encoding;
  const start = (input, timeout = opts.timeout) => {
    const child = spawnCaptured(command, argv, { ...opts, timeout }, [input ? "pipe" : "ignore", "pipe", "pipe"], input);
    collectExecFile(child, command, argv, { killSignal: opts.killSignal, limit, encoding, callback });
    return child;
  };
  // Code Graph sends a finite list of blob IDs to Git. Like the native helpers,
  // these batches must wait for stdin.end() to avoid a premature EOF.
  const snapshotBatch = isGit(command) &&
    argv.at(-2) === "cat-file" && ["--batch", "--batch-check=%(objectname) %(objectsize)"].includes(argv.at(-1));
  if (snapshotBatch || (argv.length === 1 && ["--armetiq-code-graph", "--stack-tool"].includes(argv[0]))) {
    return finiteStdin(start, opts, callback, encoding);
  }
  return start();
}

function collectExecFile(child, command, argv, { killSignal, limit, encoding, callback }) {
  let error;
  const collect = (stream, name) => {
    const chunks = [];
    let size = 0;
    stream.on("data", (chunk) => {
      const remaining = limit - size;
      if (remaining > 0) {
        const bytes = chunk.subarray(0, remaining);
        chunks.push(bytes);
        size += bytes.length;
      }
      if (chunk.length > remaining && !error) {
        error = Object.assign(new RangeError(`${name} maxBuffer length exceeded`), {
          code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        });
        child.kill(killSignal);
      }
    });
    return () => {
      const bytes = Buffer.concat(chunks, size);
      return Buffer.isEncoding(encoding) ? bytes.toString(encoding) : bytes;
    };
  };
  const stdout = collect(child.stdout, "stdout");
  const stderr = collect(child.stderr, "stderr");
  child.on("error", (cause) => { error ??= cause; });
  child.once("close", (code, signal) => {
    const out = stdout();
    const err = stderr();
    const cmd = [command, ...argv].join(" ");
    if (!error && (code !== 0 || signal !== null)) {
      error = Object.assign(new Error(`Command failed: ${cmd}\n${err}`), { code, signal, killed: child.killed });
    }
    if (error) error.cmd = cmd;
    callback?.(error ?? null, out, err);
  });
}

function finiteStdin(start, opts, callback, encoding) {
  const chunks = [];
  const timeout = captureTimeout(opts.timeout);
  const deadline = Date.now() + timeout;
  let size = 0;
  let child;
  const closeInput = () => {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", abort);
    chunks.length = 0;
  };
  const abortError = () => Object.assign(failure("Helper input was cancelled", "ABORT_ERR"), { name: "AbortError" });
  const abort = () => stdin.destroy(abortError());
  const stdin = new Writable({
    write(chunk, _, done) {
      size += chunk.length;
      if (size > 65_536) return done(failure("Helper input exceeded 64 KiB", "ENOBUFS"));
      chunks.push(chunk);
      done();
    },
    final(done) {
      if (opts.signal?.aborted) return done(abortError());
      const input = Buffer.concat(chunks, size);
      closeInput();
      try {
        child = start(input, Math.max(1, deadline - Date.now()));
        done();
      } catch (error) {
        done(error);
      }
    },
  });
  const timer = setTimeout(() => stdin.destroy(failure("Helper stdin did not end before timeout", "ETIMEDOUT")), timeout);
  if (opts.signal?.aborted) queueMicrotask(abort);
  else opts.signal?.addEventListener("abort", abort, { once: true });
  stdin.once("close", closeInput);
  stdin.on("error", (error) => {
    if (child) child.kill();
    else {
      const empty = Buffer.isEncoding(encoding) ? "" : Buffer.alloc(0);
      callback?.(error, empty, empty);
    }
  });
  return {
    stdin,
    get pid() { return child?.pid; },
    kill(signal) {
      if (child) return child.kill(signal);
      if (stdin.destroyed) return false;
      abort();
      return true;
    },
  };
}

Object.defineProperty(execFile, promisify.custom, {
  value: (...args) => {
    let child;
    const promise = new Promise((resolve, reject) => {
      child = execFile(...args, (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stdout, stderr }));
        else resolve({ stdout, stderr });
      });
    });
    return Object.assign(promise, { child });
  },
});

function inputBuffer(input, encoding) {
  if (input == null) return Buffer.alloc(0);
  if (typeof input === "string") {
    if (Buffer.byteLength(input, encoding) > inputLimit) throw failure("Sandboxed child input is too large", "ENOBUFS");
    return Buffer.from(input, encoding);
  }
  if (!ArrayBuffer.isView(input)) throw new TypeError("Sandboxed child input must be a string or an ArrayBufferView");
  if (input.byteLength > inputLimit) throw failure("Sandboxed child input is too large", "ENOBUFS");
  return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

export function spawnSync(command, args, options) {
  const [argv, opts] = argumentsFor(command, args, options);
  const stdio = slots(opts.stdio);
  if (opts.input != null && stdio[0] !== "pipe") throw failure("spawnSync input requires piped stdin");
  if (!stdio.includes("pipe")) return nativeSpawnSync(command, argv, opts);

  const encoding = opts.encoding === "buffer" ? undefined : opts.encoding;
  const limit = maxCaptureSize(opts.maxBuffer ?? undefined);
  const capture = captureFiles(stdio, inputBuffer(opts.input, encoding));
  try {
    const result = nativeSpawnSync(command, argv, {
      ...opts,
      stdio: capture.descriptors,
      input: undefined,
      timeout: captureTimeout(opts.timeout),
    });
    if (!result.output) return result;
    for (const output of capture.outputs) {
      const length = fstatSync(output.fd).size;
      const buffer = Buffer.allocUnsafe(Math.min(limit, length));
      while (output.offset < buffer.length) {
        const count = readSync(output.fd, buffer, output.offset, buffer.length - output.offset, output.offset);
        if (count === 0) break;
        output.offset += count;
      }
      const bytes = buffer.subarray(0, output.offset);
      result.output[output.index] = encoding ? bytes.toString(encoding) : bytes;
      if (length > limit) result.error ??= failure("Sandboxed child exceeded maxBuffer", "ENOBUFS");
    }
    [, result.stdout, result.stderr] = result.output;
    return result;
  } finally {
    capture.remove();
  }
}

export function execFileSync(command, args, options) {
  const [argv, opts] = argumentsFor(command, args, options);
  if (opts.shell) throw failure("Sandboxed execFileSync does not support a shell");
  const result = spawnSync(command, argv, opts);
  if (result.error || result.status !== 0 || result.signal !== null) {
    const error = result.error ?? new Error(`Command failed: ${[command, ...argv].join(" ")}\n${result.stderr ?? ""}`);
    const { pid, output, stdout, stderr, status, signal } = result;
    throw Object.assign(error, { pid, output, stdout, stderr, status, signal });
  }
  return result.stdout;
}

if (process.platform === "win32") {
  Object.assign(childProcess, {
    spawn,
    spawnSync,
    exec: unsupported("exec"),
    execSync: unsupported("execSync"),
    execFile,
    execFileSync,
    fork: unsupported("fork"),
  });
  syncBuiltinESMExports();
}
