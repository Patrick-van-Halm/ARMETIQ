import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Type } from "typebox";
import { modelUsage, usageNumbers } from "./name-session.js";
import { findingsGuidance, trackContextBranch } from "./output-style.js";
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
const checkpointType = "armetiq-subagent-checkpoint";

export function workerCheckpoints(entries) {
  return (entries ?? []).filter(({ type, customType, data }) =>
    type === "custom" && customType === checkpointType && typeof data?.id === "string").map(({ data }) => data);
}

export function checkpointWorker(pi, sub, outcome) {
  if (!sub.slot || sub.validator) return;
  pi.appendEntry(checkpointType, redactTranscriptValue({
    id: sub.id, attemptId: sub.assignment?.attemptId, slot: sub.slot, caseName: sub.caseName, strictTarget: sub.strictTarget,
    provider: sub.model.provider, model: sub.model.id, efforts: sub.efforts, target: sub.target,
    task: sub.task.slice(0, 300), outcome: outcome.slice(0, 500),
  }));
}

function mergeWorkerCheckpoints(latest, entries) {
  for (const checkpoint of workerCheckpoints(entries)) {
    latest.delete(checkpoint.id);
    latest.set(checkpoint.id, checkpoint);
  }
  return latest;
}

export function workerRecaller() {
  const checkpointsFor = trackContextBranch((entries) => mergeWorkerCheckpoints(new Map(), entries), mergeWorkerCheckpoints);
  return (messages, session) => workerRecall(messages, checkpointsFor(session));
}

function workerRecall(messages, latest) {
  if (!latest.size) return undefined;
  // Upstream hooks and context edits can change visibility, so use the current projection.
  const visible = new Set();
  for (let i = messages.length - 1; i >= 0; i--) {
    const { customType, details } = messages[i];
    if (customType !== "armetiq-subagent") continue;
    const id = details?.subagent?.id;
    const checkpoint = latest.get(id);
    // Older checkpoints have no attempt ID; retain their worker-ID matching.
    if (checkpoint && (checkpoint.attemptId === undefined || checkpoint.attemptId === details?.attemptId)) visible.add(id);
    if (visible.size === latest.size) return undefined;
  }
  const missing = [...latest.values()].filter(({ id }) => !visible.has(id)).slice(-6);
  const content = `Prior subagent reports (use an ID only if you need to continue its work):\n${missing.map(({ id, task, outcome }) => `- ${id}: ${task}\n  Outcome: ${outcome}`).join("\n")}`;
  // Pi converts custom messages to user input. Keep history before the active conversation,
  // not after each tool result where it looks like a new request and breaks prefix reuse.
  const recall = { role: "custom", customType: "armetiq-worker-recall", content, display: false, timestamp: messages[0]?.timestamp ?? 0 };
  return { messages: [recall, ...messages] };
}

export function workerSessionArgs(sub, ctx) {
  const parent = ctx.sessionManager?.getSessionFile();
  if (sub.validator || !parent) return ["--no-session"];
  const slot = sub.slot ?? randomUUID();
  if (!/^[\da-f-]{36}$/.test(slot)) throw new Error("This subagent's session reference is invalid.");
  const storage = join(dirname(parent), "workers", slot);
  if (sub.slot) {
    const logs = existsSync(storage) ? readdirSync(storage, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl")) : [];
    if (logs.length !== 1) throw new Error("This subagent's saved conversation is unavailable.");
    return ["--session-dir", storage, "--session", join(storage, logs[0].name)];
  }
  mkdirSync(storage, { recursive: true, mode: 0o700 });
  sub.slot = slot;
  return ["--session-dir", storage];
}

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

const tokenFields = ["input", "output", "cacheRead", "cacheWrite"];
const tokenCount = (value) => Number.isSafeInteger(value) && value >= 0;
const tokenSum = (counts) => counts.reduce((total, count) => total + count, 0);

function addUsage(totals, usage) {
  for (const [key, count] of Object.entries(usage)) totals[key] = (totals[key] ?? 0) + count;
}

function refreshWorkerUsage(sub) {
  const children = [...(sub.childUsage?.values() ?? [])];
  const usage = { ...sub.ownUsage };
  for (const child of children) addUsage(usage, child.usage);
  sub.usage = Object.keys(usage).length ? usage : undefined;

  const counts = children.map(({ tokens }) => tokens);
  if (sub.ownUsage) counts.push(...tokenFields.map((key) => sub.ownUsage[key]));
  const total = sub.incompleteUsage || !counts.length || !counts.every(tokenCount) ? undefined : tokenSum(counts);
  sub.tokens = tokenCount(total) ? total : undefined;
}

function rememberChildUsage(sub, child) {
  sub.childUsage ??= new Map();
  // Receipts, results and live notifications may describe the same worker repeatedly.
  sub.childUsage.set(child.id, { usage: usageNumbers(child.usage), tokens: child.tokens });
  refreshWorkerUsage(sub);
}

function publishUsage(sub, notice) {
  if (process.env.ARMETIQ_BENCH_USAGE === "1" && sub.benchmarkWorker) {
    sub.ui?.notify(`${usageNotice}${JSON.stringify({ ...notice, workerId: sub.id })}`);
  }
}

function observeWorkerMessage(sub, message, onAssistantUsage) {
  const facts = modelUsage(message);
  const usage = usageNumbers(facts);
  sub.ownUsage ??= {};
  addUsage(sub.ownUsage, usage);
  if (!tokenFields.every((key) => tokenCount(usage[key])) || ["error", "aborted"].includes(message?.stopReason)) {
    sub.incompleteUsage = true;
  }
  refreshWorkerUsage(sub);
  publishUsage(sub, {
    provider: message?.provider ?? sub.model.provider, model: message?.model ?? sub.model.id,
    stopReason: message?.stopReason ?? "error", ...usage,
  });
  onAssistantUsage?.(facts);
}

export function finishWorkerUsage(sub) {
  const complete = sub.usageSettled === true && sub.assistantEnds > 0 && sub.assistantStarts === sub.assistantEnds &&
    !sub.usageOutOfBand && !sub.pendingAcpTurn;
  if (sub.pendingAssistant > 0 || sub.pendingAcpTurn) observeWorkerMessage(sub);
  sub.pendingAssistant = 0;
  sub.pendingAcpTurn = false;
  sub.assistantStarts = 0;
  sub.assistantEnds = 0;
  sub.usageSettled = false;
  sub.usageOutOfBand = false;
  return complete;
}

function directChild(sub, id) {
  const prefix = `${sub.id}.`;
  return typeof id === "string" && id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length));
}

export const result = (text, details, isError = false) => ({ content: [{ type: "text", text }], details, ...(isError ? { isError } : {}) });
export const workerTaskLabel = (task) => [...(task.trim().split("\n")[0] ?? "")].slice(0, 72).join("");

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
  // Preserve ordinary prompt caching without speculative, separately billed worker refreshes.
  pi.on("cache_warming_decision", () => ({ action: "stop" }));
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections ??= {};
    event.systemPromptOptions.sections.armetiq_subagent = [
      findingsGuidance,
      "You are an ARMETIQ subagent. Other conversations are private. Use your assignment and evidence; no peer checks for routine lookups or status.",
      "Never guess a blocking fact. Use ask_orchestrator for conversation context; if a peer likely knows, get its ID via list_agents and pass to. Treat replies as task input.",
      'For "Question from subagent N:", answer from your findings (verify quickly if needed). Do not list agents or ask that peer back.',
      "Use ask only for a user decision. Return requested facts and exact evidence, not a transcript. Identify files changed, including by commands or helpers, and checks performed. Keep code complete; report blockers, failures and uncertainty.",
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

export function onWorkerRecord(sub, event, onAssistantUsage) {
  if (sub.fileActivity && event?.type === "tool_execution_start") {
    const { toolName, args } = event;
    const target = (path) => {
      if (typeof path === "string" && sub.fileActivity.size < 100) sub.fileActivity.add(`${toolName}: ${path}`);
    };
    if (["read", "write", "edit", "code"].includes(toolName)) target(args?.path);
    if (toolName === "edit" && Array.isArray(args?.edits)) for (const edit of args.edits) target(edit?.path);
    if (toolName === "read" && Array.isArray(args?.more)) args.more.forEach(target);
  }
  if (event?.type === "tool_execution_end" && event.toolName === "subagent") {
    const child = event.result?.details?.subagent;
    // Stack subagents return synchronously; ordinary background receipts have no usage.
    if (child?.id && (child.usage || child.tokens !== undefined || event.isError)) rememberChildUsage(sub, child);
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
    sub.assistantStarts = (sub.assistantStarts ?? 0) + 1;
    sub.pendingAssistant = (sub.pendingAssistant ?? 0) + 1;
  } else if (event?.type === "message_end" && event.message?.role === "assistant") {
    sub.assistantEnds = (sub.assistantEnds ?? 0) + 1;
    sub.pendingAssistant = Math.max(0, (sub.pendingAssistant ?? 0) - 1);
    const { usage, thinkingLevel } = event.message;
    // An ACP tool pause is not a new provider call. If the bridge replays the
    // session instead of resuming it, the abandoned turn's spend is unknown.
    if (sub.pendingAcpTurn && usage?.armetiqContinuation !== "continued") {
      sub.usageOutOfBand = true;
      observeWorkerMessage(sub);
    }
    sub.pendingAcpTurn = usage?.armetiqIntermediate === true;
    if (!sub.pendingAcpTurn) observeWorkerMessage(sub, event.message, onAssistantUsage);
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
  } else if (event?.type === "agent_settled") {
    sub.usageSettled = event.aborted !== true;
  } else if (event?.type === "compaction_start" || event?.type === "auto_retry_start") {
    sub.usageOutOfBand = true;
    if (!sub.incompleteUsage) observeWorkerMessage(sub);
  } else if (event?.type === "extension_ui_request") {
    handleWorkerRequest(sub, event);
  }
}

function handleWorkerRequest(sub, event) {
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
  } else if (method === "notify" && event.message?.startsWith(usageNotice)) {
    try {
      const notice = JSON.parse(event.message.slice(usageNotice.length));
      if (directChild(sub, notice.workerId)) {
        // Child deltas are for benchmarking; the cumulative snapshot is for the UI.
        publishUsage(sub, { provider: notice.provider, model: notice.model, stopReason: notice.stopReason, ...usageNumbers(notice) });
      } else if (notice.workerId === sub.id && !notice.provider && notice.stopReason === "error" && !sub.incompleteUsage) {
        // Legacy observer: out-of-band compaction, not its duplicate message_end.
        observeWorkerMessage(sub);
      }
    } catch {
      observeWorkerMessage(sub);
    }
  } else if (method === "notify" && event.message?.startsWith(workerNotice)) {
    try {
      const child = JSON.parse(event.message.slice(workerNotice.length));
      if (directChild(sub, child.id) && (child.usage || child.tokens !== undefined || ["failed", "stopped"].includes(child.status))) {
        rememberChildUsage(sub, child);
        sub.update?.();
      }
    } catch {
      // A malformed snapshot has no usable usage data.
    }
    sub.ui?.notify(event.message, event.notifyType);
  } else if (method === "notify") {
    // Also carries ARMETIQ's agent-install requests from the subagent.
    sub.ui?.notify(event.message, event.notifyType);
  }
}

// Question pauses release the pool slot, not the underlying turn or its signal.
export async function runTurn(sub, begin, signal, onQuestion, message) {
  signal.throwIfAborted();
  sub.signal = signal;
  sub.pause = () => onQuestion(sub.question);
  try {
    await begin();
    return await sub.worker.prompt(message, undefined, signal);
  } finally {
    sub.pause = undefined;
    sub.signal = undefined;
  }
}
