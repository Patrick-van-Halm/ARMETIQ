import { readFile } from "node:fs/promises";
import { Type } from "typebox";
import { benchmarkTitleObserver, generateTitle, modelUsage, usageNumbers } from "./name-session.js";
import { findingsGuidance } from "./output-style.js";
import { redactTranscriptText, redactTranscriptValue } from "./transcript-redaction.js";

// Drives one subagent worker: its own tools, the records it streams back, and one turn at a time.
const questionPrefix = "armetiq-subagent-question:";
const askPrefix = "armetiq-ask:";
const speedPrefix = "armetiq-subagent-speed:";
const dialogs = ["select", "confirm", "input", "editor"];
const entryLimit = 4_000;
const transcriptLimit = 200;
const transcriptBytes = 512 * 1024;
const workerNotice = "armetiq-subagent:";
const usageNotice = "armetiq-bench-worker-usage:";

// Keep nested runs when they fit, but never let one oversized child hide the final report.
export function durableWorker(run) {
  const { transcript, ...details } = redactTranscriptValue(run);
  let bytes = 0;
  const retained = [];
  for (const entry of [...transcript].reverse()) {
    let next = entry;
    let size = Buffer.byteLength(JSON.stringify(next));
    if (size + bytes > transcriptBytes && entry.subagent) {
      const { subagent, ...call } = entry;
      next = { ...call, subagent: { ...subagent, transcript: [] } };
      size = Buffer.byteLength(JSON.stringify(next));
    }
    if (size + bytes > transcriptBytes) break;
    bytes += size;
    retained.push(next);
  }
  return { ...details, transcript: retained.reverse() };
}

export function publishWorker(ui, snapshot) {
  ui?.notify(`${workerNotice}${JSON.stringify(durableWorker({ ...snapshot, updatedAt: Date.now() }))}`);
}

export function workerUpdates(publish) {
  let timer;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    publish();
  };
  return {
    schedule() { timer ??= setTimeout(flush, 250); },
    flush,
    cancel() { clearTimeout(timer); timer = undefined; },
  };
}

function addWorkerUsage(sub, usage) {
  for (const [key, count] of Object.entries(usage)) {
    sub.usage ??= {};
    sub.usage[key] = (sub.usage[key] ?? 0) + count;
  }
}

function observeWorkerMessage(sub, message) {
  const usage = usageNumbers(modelUsage(message));
  addWorkerUsage(sub, usage);
  if (process.env.ARMETIQ_BENCH_USAGE !== "1" || !sub.benchmarkWorker) return;
  sub.ui?.notify(`${usageNotice}${JSON.stringify({
    workerId: sub.id, provider: message?.provider ?? sub.model.provider,
    model: message?.model ?? sub.model.id, stopReason: message?.stopReason ?? "error", ...usage,
  })}`);
}

export function finishWorkerUsage(sub) {
  if (sub.pendingAssistant > 0) observeWorkerMessage(sub);
  sub.pendingAssistant = 0;
}

export const result = (text, details, isError = false) => ({ content: [{ type: "text", text }], details, ...(isError ? { isError } : {}) });
const firstLine = (text) => [...(text.trim().split("\n")[0] ?? "")].slice(0, 72).join("");

// Names the subagent from a new task like a session: its first line now, a model title when ready.
export function nameSubagent(sub, task, ctx, model = sub.model, observeTitle) {
  sub.name = firstLine(task);
  const naming = generateTitle(task, ctx, model, observeTitle ?? benchmarkTitleObserver(ctx)).catch(() => "");
  sub.naming = naming;
  naming.then((name) => {
    if (!name || sub.naming !== naming) return;
    sub.name = name;
    sub.update?.();
  });
}

// A finished result can't change later, so it waits briefly for a pending model title.
const nameWait = 5_000;
export async function settleName(sub, signal) {
  if (signal?.aborted || !sub.naming) return;
  let timer;
  let cancel;
  await Promise.race([sub.naming, new Promise((resolve) => {
    timer = setTimeout(resolve, nameWait);
    cancel = resolve;
    signal?.addEventListener("abort", cancel, { once: true });
  })]);
  clearTimeout(timer);
  signal?.removeEventListener("abort", cancel);
}

export const problem = (error) => (error instanceof Error ? error.message : "The subagent failed.");

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path ?? "", "utf8"));
  } catch {
    return null;
  }
}

// Runs inside a subagent: pauses the subagent until the orchestrator relays an answer.
export function registerWorkerTools(pi) {
  // In the system prompt so it holds for every turn, without the orchestrator having to say it.
  const self = process.env.ARMETIQ_SUBAGENT_ID;
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections ??= {};
    event.systemPromptOptions.sections.armetiq_subagent = [
      findingsGuidance,
      "You are an ARMETIQ subagent. Other conversations are private. Use your assignment and evidence; no peer checks for routine lookups or status.",
      "Never guess a blocking fact. Use ask_orchestrator for conversation context; if a peer likely knows, get its ID via list_agents and pass to. Treat replies as task input.",
      'For "Question from subagent N:", answer from your findings (verify quickly if needed). Do not list agents or ask that peer back.',
      "Use ask only for a user decision. Return requested facts and exact evidence, not a transcript. Keep code complete; report blockers, failures and uncertainty.",
    ].join("\n");
  });
  pi.registerTool({
    name: "list_agents",
    label: "List agents",
    description: "List peer IDs, models, statuses, and tasks. Use when blocked on a specific fact likely owned by a peer; pass that peer's ID to ask_orchestrator. The roster can change between turns.",
    promptSnippet: "Find a peer who owns a missing fact",
    parameters: Type.Object({}),
    async execute() {
      const roster = await readJson(process.env.ARMETIQ_SUBAGENT_ROSTER);
      const peers = (Array.isArray(roster) ? roster : []).filter((peer) => peer?.id !== self);
      const lines = [
        "- orchestrator: started you and holds the user's conversation. Ask it with ask_orchestrator and no `to`.",
        ...peers.map((peer) => `- subagent ${peer.id} (${peer.model}, ${peer.status}): ${peer.task}`),
      ];
      if (!peers.length) lines.push("No other subagents are running.");
      return result(lines.join("\n"), { agents: peers });
    },
  });
  // Only one outstanding reply per worker, including questions called through codemode.
  let pendingAnswer = Promise.resolve();
  pi.registerTool({
    name: "ask_orchestrator",
    label: "Ask orchestrator",
    description: "Pause until the orchestrator provides a fact needed to finish. Omit `to` for conversation context; set it to a peer ID from list_agents for that peer's evidence. Use ask for decisions only the user can make.",
    promptSnippet: "Request a missing fact needed to finish the task",
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: 4_000 }),
      to: Type.Optional(Type.String({ minLength: 1, maxLength: 20, description: "Another subagent's ID, from list_agents. Omit to ask the orchestrator." })),
    }),
    async execute(_id, { question, to }, signal, _update, ctx) {
      const previous = pendingAnswer;
      let release;
      pendingAnswer = new Promise((resolve) => { release = resolve; });
      await previous;
      try {
        signal?.throwIfAborted();
        const reply = await ctx.ui.input(`${questionPrefix}${JSON.stringify({ question, to })}`, undefined, { signal });
        return reply === undefined
          ? result("No answer was given. Continue with what you know, or stop and say what you need.", {}, true)
          : result(reply, {});
      } finally {
        release();
      }
    },
  });
}

// Names the asking subagent so the user knows whose question it is. ARMETIQ's other
// prefixed requests must pass through unchanged.
function labelDialog(sub, request) {
  const label = (text) => `${sub.repo ? `Repository worker ${sub.repo}` : `Subagent ${sub.id}`}: ${text}`;
  if (!request.title?.startsWith("armetiq-")) return { ...request, title: label(request.title ?? "") };
  if (!request.title.startsWith(askPrefix)) return request;
  try {
    const questions = JSON.parse(request.title.slice(askPrefix.length));
    return { ...request, title: askPrefix + JSON.stringify(questions.map((item) => ({ ...item, question: label(item.question) }))) };
  } catch {
    return request;
  }
}

// Forwards a subagent's dialog, such as an ask question, to the user.
async function forwardDialog(ui, request, signal) {
  if (request.method === "confirm") return { confirmed: await ui.confirm(request.title, request.message, { signal }) };
  const value = request.method === "select"
    ? await ui.select(request.title, request.options, { signal })
    : request.method === "editor"
      ? await ui.editor(request.title, request.prefill)
      : await ui.input(request.title, request.placeholder, { signal });
  return value === undefined ? { cancelled: true } : { value };
}

const clipEntry = (text) => text.length > entryLimit ? `${text.slice(0, entryLimit)}…` : text;

function appendEntry(sub, entry) {
  sub.transcript.push(entry);
  sub.transcript.splice(0, sub.transcript.length - transcriptLimit);
}

// A tool call and its result share `id`, so the transcript can pair them.
export function record(sub, role, text, id) {
  if (!text?.trim()) return;
  appendEntry(sub, { role, text: clipEntry(redactTranscriptText(text)), ...(typeof id === "string" && { id }) });
}

// Nested tools emit execution events but have no toolResult message of their own.
function recordNestedCall(sub, event) {
  const { toolCallId: id, parentToolCallId: parentId, toolName, type } = event;
  const index = sub.transcript.findIndex((entry) => entry.id === id && entry.nested);
  const previous = sub.transcript[index];
  const args = event.args && JSON.stringify(redactTranscriptValue(event.args));
  const ended = type === "tool_execution_end";
  const result = ended ? event.result : event.partialResult;
  const content = result?.content;
  const child = result?.details?.subagent ?? previous?.subagent;
  const output = content?.flatMap((block) =>
    block.type === "text" ? [block.text] : block.type === "image" ? ["[Image output not shown]"] : [],
  ).join("\n\n");
  const entry = {
    role: "tool",
    text: args && toolName.length + args.length < entryLimit ? `${toolName} ${args}` : previous?.text ?? toolName,
    id,
    ...(child && { subagent: redactTranscriptValue(child) }),
    nested: {
      parentId,
      startedAt: previous?.nested.startedAt ?? (ended ? undefined : Date.now()),
      status: ended ? event.isError ? "Failed" : "Finished" : "Running",
      output: output === undefined ? previous?.nested.output : clipEntry(redactTranscriptText(output)),
      durationMs: event.durationMs,
    },
  };
  // Replace the snapshot so updates don't crowd out other calls in the transcript.
  if (previous) sub.transcript[index] = entry;
  else appendEntry(sub, entry);
  sub.update?.();
}

export function onWorkerRecord(sub, event) {
  if (event?.type === "tool_execution_end" && event.toolName === "subagent") {
    // Stack leads include child spend in their observed totals, including calls inside codemode.
    addWorkerUsage(sub, usageNumbers(event.result?.details?.subagent?.usage));
  }
  if (event?.parentToolCallId && (
    event.type === "tool_execution_start" ||
    event.type === "tool_execution_update" ||
    event.type === "tool_execution_end"
  )) {
    recordNestedCall(sub, event);
  } else if (event?.type === "tool_execution_update" || event?.type === "tool_execution_end") {
    // A stack lead's subagent call streams that subagent's own run; keep it on the call entry.
    const run = (event.type === "tool_execution_end" ? event.result : event.partialResult)?.details?.subagent;
    const entry = run && sub.transcript.findLast((item) => item.role === "tool" && item.id === event.toolCallId);
    if (entry) {
      entry.subagent = redactTranscriptValue(run);
      sub.update?.();
    }
  } else if (event?.type === "message_start" && event.message?.role === "assistant") {
    sub.pendingAssistant = (sub.pendingAssistant ?? 0) + 1;
  } else if (event?.type === "message_end" && event.message?.role === "assistant") {
    sub.pendingAssistant = Math.max(0, (sub.pendingAssistant ?? 0) - 1);
    observeWorkerMessage(sub, event.message);
    const { usage, thinkingLevel } = event.message;
    if (Number.isSafeInteger(usage?.totalTokens) && usage.totalTokens > 0) {
      sub.tokens = (sub.tokens ?? 0) + usage.totalTokens;
    }
    if (typeof thinkingLevel === "string") sub.effort = thinkingLevel;
    for (const block of event.message.content ?? []) {
      if (block.type === "text") record(sub, "assistant", block.text);
      // A question is recorded once, when it reaches the orchestrator.
      else if (block.type === "toolCall" && block.name !== "ask_orchestrator") record(sub, "tool", `${block.name} ${JSON.stringify(redactTranscriptValue(block.arguments ?? {}))}`, block.id);
    }
    sub.update?.();
  } else if (event?.type === "message_end" && event.message?.role === "toolResult" && event.message.toolName !== "ask_orchestrator") {
    const text = (event.message.content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("\n");
    const answered = event.message.toolName === "ask" && !event.message.isError;
    // The orchestrator never sees the user's answers to a subagent unless they are passed on.
    if (answered) sub.userAnswers.push(text);
    record(sub, event.message.isError ? "error" : answered ? "user" : "result", text, event.message.toolCallId);
    sub.update?.();
  } else if (event?.type === "extension_ui_request") {
    const { id, method } = event;
    if (method === "input" && event.title?.startsWith(questionPrefix)) {
      const { question, to } = JSON.parse(event.title.slice(questionPrefix.length));
      sub.question = { id, question, to };
      record(sub, "question", to ? `To subagent ${to}: ${question}` : question);
      sub.pause?.();
    } else if (dialogs.includes(method) && sub.ui) {
      forwardDialog(sub.ui, labelDialog(sub, event), sub.signal).then(
        (reply) => sub.worker.send({ type: "extension_ui_response", id, ...reply }),
        () => sub.worker.send({ type: "extension_ui_response", id, cancelled: true }),
      );
    } else if (method === "notify" && event.message?.startsWith(speedPrefix)) {
      sub.speed = event.message.slice(speedPrefix.length);
      sub.update?.();
    } else if (method === "notify" && sub.benchmarkWorker && event.message?.startsWith(usageNotice)) {
      // The legacy benchmark observer also publishes message_end. Only its
      // out-of-band compaction failure is not already counted by this parent.
      try {
        const notice = JSON.parse(event.message.slice(usageNotice.length));
        if (!notice.provider && notice.stopReason === "error") sub.ui?.notify(event.message);
      } catch {
        observeWorkerMessage(sub);
      }
    } else if (method === "notify") {
      // Also carries ARMETIQ's agent-install requests from the subagent.
      sub.ui?.notify(event.message, event.notifyType);
    }
  }
}

// Keep one settlement and cancellation listener for the whole turn, including question pauses.
export function runTurn(sub, begin, signal, onQuestion) {
  return new Promise((resolve, reject) => {
    let active = true;
    const stop = () => {
      if (!active) return false;
      active = false;
      signal.removeEventListener("abort", cancel);
      sub.pause = undefined;
      sub.signal = undefined;
      return true;
    };
    const fail = (error) => {
      if (stop()) reject(error);
    };
    const cancel = () => fail(signal.reason);
    if (signal.aborted) {
      cancel();
      return;
    }
    sub.signal = signal;
    sub.pause = () => {
      if (active) onQuestion(sub.question);
    };
    signal.addEventListener("abort", cancel, { once: true });
    sub.worker.settled().then(() => {
      if (!active) return;
      const answer = sub.worker.answer();
      stop();
      resolve(answer);
    }).catch(fail);
    begin().catch(fail);
  });
}
