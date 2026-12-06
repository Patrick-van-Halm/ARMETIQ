import { renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Type } from "typebox";
import { generateTitle } from "./name-session.js";
import { PiWorker } from "./pi-rpc-worker.js";

const questionPrefix = "armetiq-subagent-question:";
const askPrefix = "armetiq-ask:";
const speedPrefix = "armetiq-subagent-speed:";
const dialogs = ["select", "confirm", "input", "editor"];
const entryLimit = 4_000;
const transcriptLimit = 200;
const turnLimit = 30 * 60_000;

const result = (text, details, isError = false) => ({ content: [{ type: "text", text }], details, ...(isError ? { isError } : {}) });
const firstLine = (text) => [...(text.trim().split("\n")[0] ?? "")].slice(0, 72).join("");

// Names the subagent from a new task like a session: its first line now, a model title when ready.
function nameSubagent(sub, task, ctx) {
  sub.name = firstLine(task);
  const naming = generateTitle(task, ctx, sub.model).catch(() => "");
  sub.naming = naming;
  naming.then((name) => {
    if (!name || sub.naming !== naming) return;
    sub.name = name;
    sub.update?.();
  });
}

// A finished result can't change later, so it waits briefly for a pending model title.
const nameWait = 5_000;
async function settleName(sub) {
  let timer;
  await Promise.race([sub.naming, new Promise((resolve) => { timer = setTimeout(resolve, nameWait); })]);
  clearTimeout(timer);
}

const problem = (error) => (error instanceof Error ? error.message : "The subagent failed.");

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path ?? "", "utf8"));
  } catch {
    return null;
  }
}

// Runs inside a subagent: pauses the subagent until the orchestrator relays an answer.
function registerWorkerTools(pi) {
  // In the system prompt so it holds for every turn, without the orchestrator having to say it.
  const self = process.env.ARMETIQ_SUBAGENT_ID;
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections ??= {};
    event.systemPromptOptions.sections.armetiq_subagent = [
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
  const label = (text) => `Subagent ${sub.id}: ${text}`;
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
function record(sub, role, text, id) {
  if (!text?.trim()) return;
  appendEntry(sub, { role, text: clipEntry(text), ...(typeof id === "string" && { id }) });
}

// Nested tools emit execution events but have no toolResult message of their own.
function recordNestedCall(sub, event) {
  const { toolCallId: id, parentToolCallId: parentId, toolName, type } = event;
  const index = sub.transcript.findIndex((entry) => entry.id === id && entry.nested);
  const previous = sub.transcript[index];
  const args = event.args && JSON.stringify(event.args);
  const ended = type === "tool_execution_end";
  const content = (ended ? event.result : event.partialResult)?.content;
  const output = content?.flatMap((block) =>
    block.type === "text" ? [block.text] : block.type === "image" ? ["[Image output not shown]"] : [],
  ).join("\n\n");
  const entry = {
    role: "tool",
    text: args && toolName.length + args.length < entryLimit ? `${toolName} ${args}` : previous?.text ?? toolName,
    id,
    nested: {
      parentId,
      startedAt: previous?.nested.startedAt ?? (ended ? undefined : Date.now()),
      status: ended ? event.isError ? "Failed" : "Finished" : "Running",
      output: output === undefined ? previous?.nested.output : clipEntry(output),
      durationMs: event.durationMs,
    },
  };
  // Replace the snapshot so updates don't crowd out other calls in the transcript.
  if (previous) sub.transcript[index] = entry;
  else appendEntry(sub, entry);
  sub.update?.();
}

function onWorkerRecord(sub, event) {
  if (event?.parentToolCallId && (
    event.type === "tool_execution_start" ||
    event.type === "tool_execution_update" ||
    event.type === "tool_execution_end"
  )) {
    recordNestedCall(sub, event);
  } else if (event?.type === "message_end" && event.message?.role === "assistant") {
    const { usage, thinkingLevel } = event.message;
    if (Number.isSafeInteger(usage?.totalTokens) && usage.totalTokens > 0) {
      sub.tokens = (sub.tokens ?? 0) + usage.totalTokens;
    }
    if (typeof thinkingLevel === "string") sub.effort = thinkingLevel;
    for (const block of event.message.content ?? []) {
      if (block.type === "text") record(sub, "assistant", block.text);
      // A question is recorded once, when it reaches the orchestrator.
      else if (block.type === "toolCall" && block.name !== "ask_orchestrator") record(sub, "tool", `${block.name} ${JSON.stringify(block.arguments ?? {})}`, block.id);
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
    } else if (method === "notify") {
      // Also carries ARMETIQ's agent-install requests from the subagent.
      sub.ui?.notify(event.message, event.notifyType);
    }
  }
}

// Runs one turn and resolves when the subagent finishes or pauses with a question.
function runTurn(sub, begin, signal) {
  return new Promise((resolve, reject) => {
    // A settle from an earlier, paused turn must not end this one.
    const turn = {};
    sub.turn = turn;
    const stop = () => {
      if (sub.turn !== turn) return false;
      signal.removeEventListener("abort", cancel);
      sub.turn = undefined;
      sub.pause = undefined;
      sub.signal = undefined;
      return true;
    };
    sub.signal = signal;
    const fail = (error) => {
      if (stop()) reject(error);
    };
    sub.pause = () => {
      if (stop()) resolve({ question: sub.question });
    };
    const cancel = () => {
      if (!stop()) return;
      sub.worker.close("The subagent was stopped. Any running command may have changed the checkout.");
      reject(new Error(sub.worker.error));
    };
    if (signal.aborted) {
      cancel();
      return;
    }
    signal.addEventListener("abort", cancel, { once: true });
    sub.worker.settled().then(() => {
      if (sub.turn === turn) {
        const answer = sub.worker.answer();
        stop();
        resolve({ answer });
      }
    }).catch(fail);
    begin().catch(fail);
  });
}

// Subagents read this roster before every turn, so each knows who else may hold a detail it needs.
function rosterWriter(subagents) {
  const file = join(dirname(process.env.ARMETIQ_SUBAGENT_ARGS ?? ""), "subagent-roster.json");
  const staging = `${file}.tmp`;
  const write = () => {
    const roster = [...subagents.values()].map(({ id, model, task, status }) => ({ id, model: model.name, task: task.slice(0, 300), status }));
    try {
      // Publish each snapshot before dispatch, without exposing a partial roster to workers.
      writeFileSync(staging, JSON.stringify(roster));
      renameSync(staging, file);
    } catch {
      // The worker can continue without peer context if the roster is unavailable.
    }
  };
  return { file, write };
}

export default async function (pi) {
  if (process.env.ARMETIQ_SUBAGENT_ROLE === "worker") return registerWorkerTools(pi);
  if ((await readJson(process.env.ARMETIQ_SUBAGENT_FILE))?.enabled !== true) return;
  const subagents = new Map();
  const roster = rosterWriter(subagents);
  let nextId = 1;
  pi.on("session_shutdown", () => {
    for (const sub of subagents.values()) sub.worker.close();
    subagents.clear();
  });

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    exposure: "model-only",
    description: "Start a subagent on a self-contained task, or continue one by id to answer its question or follow up. It has your workspace tools, possibly on another model, but not this conversation, so include every detail it needs. Relay its questions for you or another subagent.",
    promptSnippet: "Delegate a task to a subagent, or answer a subagent's question",
    promptGuidelines: ["Delegate when asked or for substantial independent work. Give each worker exactly one task with its objective, sources, constraints and expected evidence. Answer blocking questions on that task. For a later task, reuse the worker only if it is similar and its prior context helps; otherwise start fresh. Do small or tightly coupled work yourself. Relay peer questions and verify unsupported claims. Match each subagent call to its result before reporting status. Use finished results even after a long wait; elapsed time alone does not mean a timeout."],
    parameters: Type.Object({
      task: Type.String({ minLength: 1, maxLength: 16_000, description: "The task, your answer to its question, or a follow-up" }),
      id: Type.Optional(Type.String({ minLength: 1, maxLength: 20, description: "Continue this subagent instead of starting a new one" })),
    }),
    async execute(_id, { task, id }, signal, onUpdate, ctx) {
      let sub = id ? subagents.get(id) : undefined;
      if (id && !sub) return result(`Subagent ${id} is not available in this Pi engine session. IDs from earlier engine sessions cannot be reused. Known IDs in this session: ${[...subagents.keys()].join(", ") || "none"}. If you still need the work, call subagent without an id and include the task and any relevant prior findings. No replacement was started.`, {}, true);
      if (sub?.pause) return result(`Subagent ${id} is busy. Wait for its current call to finish.`, {}, true);
      if (sub?.worker.error) {
        subagents.delete(sub.id);
        roster.write();
        return result(`Subagent ${sub.id} has stopped: ${sub.worker.error} This worker cannot be resumed. If you still need the work, call subagent without an id and include the task and any relevant prior findings. No replacement was started.`, {}, true);
      }
      const answers = () => (sub.userAnswers.length ? `\n\nThe user answered the subagent's questions:\n${sub.userAnswers.join("\n")}` : "");
      const details = () => ({
        subagent: {
          id: sub.id, name: sub.name, model: sub.model.name, effort: sub.effort, speed: sub.speed,
          tokens: sub.tokens, transcript: [...sub.transcript],
        },
      });
      if (!sub) {
        const saved = await readJson(process.env.ARMETIQ_SUBAGENT_FILE);
        // Automatic, or a preferred model that is no longer connected, uses this session's model.
        const model = ctx.modelRegistry.getAvailable().find((item) => item.provider === saved?.provider && item.id === saved?.id) ?? ctx.model;
        if (!model) return result("No model is selected for the subagent. Pick one in Settings, under Providers.", {}, true);
        // Automatic, or an effort the model does not support, uses this session's effort.
        const efforts = [saved?.effort, pi.getThinkingLevel()].filter((level) => typeof level === "string");
        const args = await readJson(process.env.ARMETIQ_SUBAGENT_ARGS);
        if (!Array.isArray(args)) return result("Subagents are unavailable in this session. Start a new session and try again.", {}, true);
        sub = { id: String(nextId++), model, efforts, task, status: "working", transcript: [], started: false, userAnswers: [] };
        sub.worker = new PiWorker({
          executable: join(process.env.ARMETIQ_PI_INSTALL ?? "", process.platform === "win32" ? "pi.exe" : "pi"),
          args: [...args, "--no-session"],
          cwd: ctx.cwd,
          env: { ...process.env, ARMETIQ_SUBAGENT_ROLE: "worker", ARMETIQ_SUBAGENT_ID: sub.id, ARMETIQ_SUBAGENT_ROSTER: roster.file },
          onRecord: (event) => onWorkerRecord(sub, event),
        });
        subagents.set(sub.id, sub);
      }
      const setStatus = (status) => {
        sub.status = status;
        roster.write();
      };
      setStatus("working");
      sub.ui = ctx.ui;
      sub.update = () => onUpdate?.(result(`Subagent ${sub.id} (${sub.model.name}) is working…`, details()));
      record(sub, "orchestrator", task);
      const pending = sub.question;
      // Answers and relayed peer questions continue the current task, so only new work renames it.
      if (!pending && !task.startsWith("Question from subagent ")) nameSubagent(sub, task, ctx);
      sub.update();
      sub.question = undefined;
      const begin = pending
        ? async () => sub.worker.send({ type: "extension_ui_response", id: pending.id, value: task })
        : async () => {
            if (!sub.started) {
              sub.started = true;
              await sub.worker.request({ type: "set_model", provider: sub.model.provider, modelId: sub.model.id });
              const { levels } = (await sub.worker.request({ type: "get_available_thinking_levels" })) ?? {};
              const level = sub.efforts.find((effort) => Array.isArray(levels) && levels.includes(effort));
              if (level) await sub.worker.request({ type: "set_thinking_level", level });
              const state = await sub.worker.request({ type: "get_state" });
              sub.effort = state?.thinkingLevel;
              sub.update();
            }
            const data = await sub.worker.request({ type: "prompt", message: id ? task : `Subagent ${sub.id} assignment:\n${task}` });
            if (data?.disposition === "handled") throw new Error("The subagent did not start its task.");
          };
      try {
        sub.userAnswers = [];
        const outcome = await runTurn(sub, begin, AbortSignal.any([AbortSignal.timeout(turnLimit), ...(signal ? [signal] : [])]));
        await settleName(sub);
        if (outcome.answer !== undefined) {
          setStatus("finished; can answer questions");
          const assignment = sub.task.replace(/\s+/g, " ").slice(0, 160);
          return result(`Subagent ${sub.id} (${sub.model.name}) finished:\nAssignment: ${assignment}\n\n${outcome.answer}${answers()}\n\nSend a follow-up with id "${sub.id}" if needed in this Pi engine session. After an engine restart, omit the id and include the context the new worker needs.`, details());
        }
        const { question, to } = outcome.question;
        setStatus("waiting for an answer");
        const peer = to ? subagents.get(to) : undefined;
        const relay = to && (!peer || peer.worker.error)
          ? `It asks subagent ${to}, which has stopped. Answer it yourself by calling subagent with id "${sub.id}", or say the peer is unavailable.`
          : peer?.question
          ? `It asks subagent ${to}, which is itself waiting for an answer. Answer subagent ${to} first, because your next message to it answers its question.`
          : to
          ? `It asks subagent ${to}. Call subagent with id "${to}" and a task that starts with "Question from subagent ${sub.id}:" followed by the question, then pass the reply to subagent ${sub.id} with id "${sub.id}".`
          : `Answer it by calling subagent with id "${sub.id}" and your answer as task.`;
        return result(`Subagent ${sub.id} (${sub.model.name}) paused with a question:\n${question}${answers()}\n\n${relay}`, details());
      } catch (error) {
        if (sub.worker.error) subagents.delete(sub.id);
        setStatus("stopped");
        record(sub, "error", problem(error));
        return result(`Subagent ${sub.id}: ${problem(error)}`, details(), true);
      }
    },
  });
}
