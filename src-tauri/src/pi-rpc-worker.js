import { spawn } from "node:child_process";

const rpcLimit = 8 * 1024 * 1024;

const assistantText = (message) =>
  message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");

// One Pi engine process in RPC mode. `request` awaits a command's response, `onRecord` sees every
// other record, and `prompt` runs one turn to its final answer.
export class PiWorker {
  #child;
  #pending = new Map();
  #waiters = [];
  #next = 0;
  #buffer = "";
  #answer = "";
  #failed = true;
  error = null;

  constructor({ executable, args, cwd, env, launch, onRecord }) {
    this.#child = spawn(executable, launch ? args : ["--mode", "rpc", ...args], { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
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
      }
      if (this.#buffer.length > rpcLimit) this.close("The Pi worker exceeded its response limit.");
    });
    if (launch) this.send(launch);
  }

  #receive(record, onRecord) {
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
      this.#failed = !["stop", "length"].includes(record.message.stopReason);
      this.#answer = assistantText(record.message);
    } else if (record?.type === "agent_settled") {
      for (const waiter of this.#waiters.splice(0)) waiter.resolve();
    }
    onRecord?.(record);
  }

  send(record) {
    if (!this.error) this.#child.stdin.write(`${JSON.stringify(record)}\n`);
  }

  request(command) {
    if (this.error) return Promise.reject(new Error(this.error));
    const id = `worker-${this.#next++}`;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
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
    if (this.#failed || !this.#answer.trim()) throw new Error("The Pi worker finished without a usable answer.");
    return this.#answer;
  }

  async prompt(message, onReady) {
    const settled = this.settled();
    const data = await this.request({ type: "prompt", message });
    if (data?.disposition === "handled") throw new Error("The Pi worker did not start its assignment.");
    onReady?.((message) => this.request({ type: "steer", message }));
    await settled;
    return this.answer();
  }

  close(reason = "The Pi worker was closed.") {
    if (this.error) return;
    this.error = reason;
    for (const waiter of [...this.#pending.values(), ...this.#waiters.splice(0)]) waiter.reject(new Error(reason));
    this.#pending.clear();
    if (!this.#child.stdin.destroyed) {
      this.#child.stdin.write(`${JSON.stringify({ type: "abort" })}\n`);
      this.#child.stdin.end();
    }
    setTimeout(() => this.#child.kill(), 500).unref?.();
  }
}

// Runs one task in a fresh worker. Each step is `{ command, check? }`; `check(data)` returns an
// error message to stop. The last step is the task prompt.
export async function runPiWorker({ executable, args, steps, signal, cwd, env, launch, onRecord, onReady, onStart }) {
  if (signal.aborted) throw new Error("Worker cancelled before launch.");
  const worker = new PiWorker({ executable, args, cwd, env, launch, onRecord });
  onStart?.(worker);
  const cancel = () => worker.close("The worker was stopped. Any running command may have changed the checkout.");
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (const { command, check } of steps.slice(0, -1)) {
      const response = await worker.request(command);
      const error = check?.(response);
      if (error) throw new Error(error);
    }
    return await worker.prompt(steps.at(-1).command.message, onReady);
  } finally {
    signal.removeEventListener("abort", cancel);
    worker.close();
  }
}
