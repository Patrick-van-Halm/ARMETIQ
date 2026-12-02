class Queue {
  items = [];
  waiter = null;

  push(item) {
    if (this.waiter) {
      this.waiter(item);
      this.waiter = null;
    } else this.items.push(item);
  }

  next() {
    return this.items.length
      ? Promise.resolve(this.items.shift())
      : new Promise((resolve) => { this.waiter = resolve; });
  }
}

const PI_TOOL = /^mcp__pi__(.+)$/;

// One ACP session that stands in for one Pi conversation. The agent plays the model only:
// when it calls a Pi tool over MCP, the call waits here while Pi runs the tool and starts
// the next provider turn, which answers it.
export class AcpSession {
  events = new Queue();
  calls = new Map();
  expected = new Set();
  waiting = new Map();
  results = new Map();
  prompting = false;
  closed = false;

  constructor({ connection, tools, toolServer }) {
    this.connection = connection;
    this.tools = tools;
    this.route = toolServer.add({ tools, call: (message, reply) => this.toolCall(message, reply) });
  }

  async open(params) {
    const { sessionId } = await this.connection.request("session/new", {
      ...params,
      mcpServers: [{ type: this.route.type, name: this.route.name, url: this.route.url, headers: this.route.headers }],
    });
    this.sessionId = sessionId;
    this.unlisten = this.connection.listen(sessionId, (update) => this.update(update));
    return sessionId;
  }

  update(update) {
    if (update.sessionUpdate === "_closed") {
      this.events.push({ type: "closed" });
      return;
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const name = toolName(update);
      const known = this.calls.get(update.toolCallId);
      if (!known && !name) return;
      const call = known ?? { id: update.toolCallId, name, arguments: {}, reported: false, complete: false };
      // Claude Code streams a call's input as the model writes it, so only its MCP request is complete.
      if (update._meta?.claudeCode) call.streamed = true;
      if (update.rawInput && typeof update.rawInput === "object") {
        call.arguments = update.rawInput;
        // Other agents often announce a call before its input is known, then send the input in an update.
        call.complete ||= !call.streamed &&
          (update.sessionUpdate === "tool_call_update" || Object.keys(update.rawInput).length > 0);
      }
      this.calls.set(call.id, call);
      this.inputChanged?.();
      return;
    }
    this.events.push({ type: "update", update });
  }

  // Claude Code reports which tool call this is. Other agents are matched by name and input.
  toolCall(message, reply) {
    const { name, arguments: args = {}, _meta } = message.params ?? {};
    let id = _meta?.["claudecode/toolUseId"];
    if (typeof id !== "string") {
      const input = JSON.stringify(args);
      const match = [...this.calls.values()].find((call) =>
        call.name === name && !this.waiting.has(call.id) && !call.answered && JSON.stringify(call.arguments) === input);
      id = match?.id ?? `acp_${Math.random().toString(36).slice(2)}`;
    }
    const call = this.calls.get(id);
    if (call) {
      call.answered = true;
      call.arguments = args;
      call.complete = true;
    } else this.calls.set(id, { id, name, arguments: args, reported: false, answered: true, complete: true });
    if (this.results.has(id)) {
      reply(this.results.get(id));
      this.results.delete(id);
      return;
    }
    this.waiting.set(id, reply);
    // The agent runs tools only after the model's message is complete, so its first
    // unanswered tool call marks the end of this provider turn.
    this.events.push({ type: "tools" });
  }

  // Session updates and MCP calls arrive on different channels, so the input of a later call
  // in the same message can still be on its way when the first call reaches Pi. The wait keeps
  // parallel calls in one batch; a call still incomplete after it is reported with its own request.
  // Claude Code sends the requests of parallel calls together, and a later sequential call's request
  // only after this batch is answered, so waiting long for a streamed call gains nothing.
  async inputsReady(timeout = 2_000, streamedTimeout = 300) {
    const started = Date.now();
    for (;;) {
      const pending = [...this.calls.values()].filter((call) => !call.reported && !call.complete);
      const remaining = started + (pending.every((call) => call.streamed) ? streamedTimeout : timeout) - Date.now();
      if (!pending.length || remaining <= 0) return;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.inputChanged = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.inputChanged = null;
    }
  }

  // The Pi tool calls of the message that just ended whose input is known, in the order the model
  // made them. Claude Code runs tools that are not read-only one at a time, so a later call's input
  // may only arrive with its own MCP request; it is reported then, never with empty arguments.
  takeToolCalls() {
    const calls = [];
    for (const call of this.calls.values()) {
      if (call.reported) continue;
      if (!call.complete) continue;
      calls.push(call);
    }
    for (const call of calls) {
      call.reported = true;
      this.expected.add(call.id);
    }
    return calls;
  }

  answers(ids) {
    return [...this.expected].every((id) => ids.has(id));
  }

  answer(id, result) {
    if (!this.expected.delete(id)) return;
    const reply = this.waiting.get(id);
    if (reply) {
      this.waiting.delete(id);
      reply(result);
    } else this.results.set(id, result);
  }

  prompt(content) {
    this.prompting = true;
    this.connection.request("session/prompt", { sessionId: this.sessionId, prompt: content }).then(
      (result) => {
        this.prompting = false;
        this.events.push({ type: "done", result });
      },
      (error) => {
        this.prompting = false;
        this.events.push({ type: "error", error });
      },
    );
  }

  cancel() {
    if (this.sessionId && this.prompting) this.connection.notify("session/cancel", { sessionId: this.sessionId });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.cancel();
    for (const reply of this.waiting.values()) {
      reply({ isError: true, content: [{ type: "text", text: "This conversation was closed." }] });
    }
    this.waiting.clear();
    this.route.remove();
    this.unlisten?.();
    if (this.sessionId && this.connection.info?.agentCapabilities?.sessionCapabilities?.close) {
      this.connection.request("session/close", { sessionId: this.sessionId }).catch(() => {});
    }
    this.events.push({ type: "closed" });
  }
}

function toolName(update) {
  const name = update.name ?? update._meta?.claudeCode?.toolName ?? update.title?.match(/^pi: (\S+)$/)?.[1];
  if (typeof name !== "string") return null;
  return name.match(PI_TOOL)?.[1] ?? (update.title?.startsWith("pi: ") ? name : null);
}
