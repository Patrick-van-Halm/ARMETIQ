import { spawn } from "node:child_process";

const rpcLimit = 8 * 1024 * 1024;

const assistantText = (message) =>
  message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");

// Only the adapter's projected quota marker may cross the worker error boundary.
function modelFailure({ stopReason, errorMessage, armetiqQuota }) {
  if (stopReason !== "error") return undefined;
  if (armetiqQuota && typeof armetiqQuota === "object" && !Array.isArray(armetiqQuota)) {
    const resetsAt = armetiqQuota.resetsAt;
    return Object.assign(new Error("The Pi worker reached the provider's usage limit."), {
      armetiqQuota: Number.isSafeInteger(resetsAt) && resetsAt > 0 ? { resetsAt } : {},
    });
  }
  if (/timed?\s*out|ETIMEDOUT/i.test(errorMessage ?? "")) return new Error("The Pi worker's model request timed out.");
  return undefined;
}

// One Pi engine process in RPC mode. `request` awaits a command's response, `onRecord` sees every
// other record, and `prompt` runs one turn to its final answer.
export class PiWorker {
  #child;
  #pending = new Map();
  #waiters = [];
  #next = 0;
  #buffer = "";
  #answer = "";
  #outcome;
  #failure;
  #healthTimer;
  #healthId;
  #turn;
  #shutdownMs;
  error = null;

  constructor({ executable, args, cwd, env, launch, onRecord, prefix = [], shutdownMs = 500 }) {
    this.#shutdownMs = shutdownMs;
    const command = launch ? args : ["--mode", "rpc", ...args];
    this.#child = spawn(executable, [...prefix, ...command], { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    this.closed = new Promise((resolve) => this.#child.once("close", resolve));
    this.#child.on("error", () => this.close("Could not start the Pi worker."));
    this.#child.on("close", () => this.close("The Pi worker disconnected before completing its task."));
    this.#child.stdin.on("error", () => this.close("Could not communicate with the Pi worker."));
    this.#child.stdout.setEncoding("utf8");
    this.#child.stdout.on("data", (chunk) => {
      this.#buffer += chunk;
      let end;
      while (!this.error && (end = this.#buffer.indexOf("\n")) !== -1) {
        if (end > rpcLimit) return this.close("The Pi worker exceeded its response limit.");
        const line = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 1);
        if (!line.trim()) continue;
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          return this.close("The Pi worker returned invalid RPC output.");
        }
        this.#receive(record, onRecord);
        this.#watchConnection();
      }
      if (this.#buffer.length > rpcLimit) this.close("The Pi worker exceeded its response limit.");
    });
    if (launch) this.send(launch);
  }

  // Probe a silent channel, not the age of the task. Busy work, retries and dialogs can wait indefinitely.
  #watchConnection() {
    clearTimeout(this.#healthTimer);
    this.#healthId = undefined;
    if (this.error || (!this.#turn && !this.#waiters.length && !this.#pending.size)) return;
    this.#healthTimer = setTimeout(() => {
      this.#healthId = `health-${this.#next++}`;
      this.send({ type: "get_state", id: this.#healthId });
      this.#healthTimer = setTimeout(() => {
        this.close("The Pi worker stopped responding. Check any changes before retrying.", "SIGKILL");
      }, 30_000);
    }, 60_000);
  }

  #receive(record, onRecord) {
    const turn = this.#turn;
    if (record?.type === "response" && record.id === this.#healthId && this.#healthId !== undefined) {
      this.#healthId = undefined;
      const state = record.success && record.data;
      if (turn && state?.isStreaming === false && state.isCompacting === false && state.pendingMessageCount === 0 &&
        !turn.dialogs.size && !turn.waits.size) {
        // Idle proves that the protocol stopped advancing, not that any side effects did or didn't happen.
        this.close(`The Pi worker became idle without ${turn.ready ? "settling its task" : "acknowledging its task"}. Check any changes before retrying.`);
      }
      return;
    }
    if (turn && record?.type === "response" && record.id === turn.id) {
      if (!record.success || record.data?.disposition === "handled") {
        this.#finishTurn(new Error("The Pi worker did not start its assignment."));
      } else {
        this.#ready(turn);
      }
      return;
    }
    if (record?.type === "armetiq_worker_start_error" && typeof record.message === "string") {
      this.close(record.message);
      return;
    }
    const waiter = record?.type === "response" && this.#pending.get(record.id);
    if (waiter) {
      this.#pending.delete(record.id);
      if (record.success) waiter.resolve(record.data);
      else waiter.reject(new Error(`The Pi worker rejected ${record.command ?? "a command"}.`));
      return;
    }
    if (record?.type === "message_end" && record.message?.role === "assistant") {
      this.#outcome = record.message.stopReason;
      this.#failure = modelFailure(record.message);
      this.#answer = assistantText(record.message);
    } else if (record?.type === "agent_settled") {
      if (record.aborted) this.#outcome = "aborted";
      for (const waiter of this.#waiters.splice(0)) waiter.resolve();
      // A settled run is stronger evidence of acceptance than a missing prompt response.
      if (turn) this.#finishTurn();
    } else if (turn) {
      if (record?.type === "agent_start") this.#ready(turn);
      if (record?.type === "extension_ui_request" && ["input", "confirm", "select", "editor"].includes(record.method)) {
        turn.dialogs.add(record.id);
      }
      if (record?.type === "auto_retry_start") turn.waits.add("retry");
      if (record?.type === "auto_retry_end") turn.waits.delete("retry");
      if (record?.type === "compaction_start") turn.waits.add("compaction");
      if (record?.type === "compaction_end") turn.waits.delete("compaction");
    }
    onRecord?.(record);
  }

  #ready(turn) {
    if (turn.ready) return;
    turn.ready = true;
    try {
      turn.onReady?.((message) => this.request({ type: "steer", message }));
    } catch (error) {
      this.#finishTurn(error);
      this.close();
    }
  }

  #finishTurn(error) {
    const turn = this.#turn;
    if (!turn) return;
    this.#turn = undefined;
    turn.signal?.removeEventListener("abort", turn.cancel);
    if (error) turn.reject(error);
    else {
      try {
        turn.resolve(this.answer());
      } catch (error) {
        turn.reject(error);
      }
    }
  }

  send(record) {
    if (record.type === "extension_ui_response") this.#turn?.dialogs.delete(record.id);
    if (!this.error) this.#child.stdin.write(`${JSON.stringify(record)}\n`);
  }

  request(command) {
    if (this.error) return Promise.reject(new Error(this.error));
    if (command.type === "prompt") this.#resetAnswer();
    const id = `worker-${this.#next++}`;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#watchConnection();
      this.send({ ...command, id });
    });
  }

  // Resolves when the worker next goes idle.
  settled() {
    if (this.error) return Promise.reject(new Error(this.error));
    const settled = new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }));
    settled.catch(() => {});
    return settled;
  }

  // The final answer of the last settled turn.
  answer() {
    if (this.#outcome === "aborted") throw new Error("The Pi worker's turn was aborted.");
    if (this.#outcome === "length") throw new Error(`The worker reached a response limit. Incomplete answer:\n${this.#answer}`);
    if (this.#failure) throw this.#failure;
    if (this.#outcome !== "stop" || !this.#answer.trim()) throw new Error("The Pi worker finished without a usable answer.");
    return this.#answer;
  }

  #resetAnswer() {
    this.#outcome = undefined;
    this.#failure = undefined;
    this.#answer = "";
  }

  async prompt(message, onReady, signal) {
    signal?.throwIfAborted();
    if (this.error) throw new Error(this.error);
    if (this.#turn) throw new Error("The Pi worker already has an active assignment.");
    this.#resetAnswer();
    const id = `worker-${this.#next++}`;
    const { promise, resolve, reject } = Promise.withResolvers();
    const cancel = () => this.close("The worker was stopped. Any running command may have changed the checkout.");
    this.#turn = { id, resolve, reject, onReady, signal, cancel, dialogs: new Set(), waits: new Set() };
    signal?.addEventListener("abort", cancel, { once: true });
    this.#watchConnection();
    this.send({ type: "prompt", message, id });
    return promise;
  }

  close(reason = "The Pi worker was closed.", killSignal = "SIGTERM") {
    if (this.error) return;
    this.error = reason;
    clearTimeout(this.#healthTimer);
    this.#finishTurn(new Error(reason));
    for (const waiter of [...this.#pending.values(), ...this.#waiters.splice(0)]) waiter.reject(new Error(reason));
    this.#pending.clear();
    if (!this.#child.stdin.destroyed) {
      this.#child.stdin.write(`${JSON.stringify({ type: "abort" })}\n`);
      this.#child.stdin.end();
    }
    setTimeout(() => this.#child.kill(killSignal), this.#shutdownMs).unref?.();
  }
}

// Configure before prompting. Closing rejects all outstanding PiWorker requests, even if Pi never responds.
export async function startWorker(worker, signal, configure) {
  // Pi treats SIGTERM as another request for graceful shutdown; a stuck startup may ignore it.
  const close = (reason) => worker.close(reason, "SIGKILL");
  const stopped = "The Pi worker was stopped before it could start its task.";
  const abort = () => close(stopped);
  const deadline = setTimeout(() => close("The Pi worker timed out while starting. No task was run."), 30_000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) throw new Error(stopped);
    return await configure();
  } catch (error) {
    if (!worker.error) close(error instanceof Error ? error.message : "Could not initialize the Pi worker.");
    throw error;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", abort);
  }
}

export async function workerCommand(worker, message, rejected) {
  const data = await worker.request({ type: "prompt", message });
  if (data?.disposition !== "handled") throw new Error(rejected);
}

export function initializeWorker(worker, model, efforts, strictTarget, signal, prepare) {
  return startWorker(worker, signal, async () => {
    if (prepare) await prepare(worker);
    // set_model checks model availability/auth and completes before either model-dependent read.
    await worker.request({ type: "set_model", provider: model.provider, modelId: model.id });
    const [available, state] = await Promise.all([
      worker.request({ type: "get_available_thinking_levels" }),
      worker.request({ type: "get_state" }),
    ]);
    const levels = available?.levels;
    const level = Array.isArray(levels) ? efforts.find((effort) => levels.includes(effort)) : undefined;
    let selected = state;
    if (level && level !== selected?.thinkingLevel) {
      await worker.request({ type: "set_thinking_level", level });
      selected = await worker.request({ type: "get_state" });
    }
    if (worker.error) throw new Error(worker.error);
    if (selected?.model?.provider !== model.provider || selected.model.id !== model.id) {
      throw new Error("The Pi worker could not match the selected model. No task was run.");
    }
    const actual = selected.thinkingLevel;
    if (strictTarget && (!level || actual !== level)) {
      throw new Error(`Configured reasoning effort ${JSON.stringify(efforts[0])} is unavailable. No task was run. Try another case.`);
    }
    return actual;
  });
}

// Runs one assignment in a fresh, strictly configured model worker.
export async function runPiWorker({ executable, args, model, effort, prepare, message, signal, cwd, env, launch, onRecord, onReady, onStart }) {
  signal.throwIfAborted();
  const worker = new PiWorker({ executable, args, cwd, env, launch, onRecord });
  try {
    onStart?.(worker);
    await initializeWorker(worker, model, [effort], true, signal, prepare);
    return await worker.prompt(message, onReady, signal);
  } finally {
    worker.close();
  }
}
