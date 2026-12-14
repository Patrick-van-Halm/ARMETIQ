import { randomUUID } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Type } from "typebox";
import { reportDelivery } from "./background-reports.js";
import { PiWorker } from "./pi-rpc-worker.js";
import {
  durableWorker, finishWorkerUsage, nameSubagent, onWorkerRecord, problem, publishWorker,
  readJson, record, registerWorkerTools, result, runTurn, settleName, workerUpdates,
} from "./subagent-runtime.js";

async function routing() {
  const speedFile = process.env.ARMETIQ_SPEED_FILE;
  const [profile, saved] = await Promise.all([
    speedFile && readJson(join(dirname(speedFile), "agent-profile.json")),
    readJson(process.env.ARMETIQ_SUBAGENT_FILE),
  ]);
  const cases = Array.isArray(profile?.cases)
    ? profile.cases.filter((entry) => typeof entry?.name === "string" && typeof entry.description === "string")
    : [];
  const fallback = saved?.enabled === true && (profile || process.env.ARMETIQ_SUBAGENT_PROFILE_REQUIRED !== "1") ? saved : undefined;
  return { cases, fallback };
}

const rosterStatus = {
  working: "working", waiting: "waiting for an answer", finished: "finished; can answer questions", failed: "stopped", stopped: "stopped",
};

// Subagents read this roster before every turn, so each knows who else may hold a detail it needs.
function rosterWriter(subagents) {
  const file = join(dirname(process.env.ARMETIQ_SUBAGENT_ARGS ?? ""), "subagent-roster.json");
  const staging = `${file}.tmp`;
  const write = () => {
    const roster = [...subagents.values()].map(({ id, model, task, status }) => ({ id, model: model.name, task: task.slice(0, 300), status: rosterStatus[status] }));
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

const snapshot = (sub) => ({
  id: sub.id, name: sub.name, model: sub.model.name, effort: sub.effort, speed: sub.speed, tokens: sub.tokens,
  status: sub.status, task: sub.task, startedAt: sub.startedAt, lastProgressAt: sub.lastProgressAt, finishedAt: sub.finishedAt,
  transcript: sub.transcript, caseName: sub.caseName, ...sub.assignment, usage: sub.usage,
});

const workerLabel = (sub) => `Subagent ${sub.id} (${sub.model.name}${sub.caseName ? `; case ${JSON.stringify(sub.caseName)}` : ""})`;

function relayAdvice(sub, to, subagents) {
  const peer = to ? subagents.get(to) : undefined;
  if (!to) return `Answer it by calling subagent with id "${sub.id}" and your answer as task.`;
  if (!peer || peer.worker.error) return `It asks subagent ${to}, which has stopped. Answer it yourself by calling subagent with id "${sub.id}", or say the peer is unavailable.`;
  if (peer.question) return `It asks subagent ${to}, which is itself waiting for an answer. Answer subagent ${to} first, because your next message to it answers its question.`;
  return `It asks subagent ${to}. Call subagent with id "${to}" and a task that starts with "Question from subagent ${sub.id}:" followed by the question. When the peer's reply arrives in a report, pass it to subagent ${sub.id} with id "${sub.id}".`;
}

export default async function (pi) {
  if (process.env.ARMETIQ_SUBAGENT_ROLE === "worker") return registerWorkerTools(pi);
  if (!process.env.ARMETIQ_SUBAGENT_ARGS) return;
  const initial = await routing();
  let hasCases = initial.cases.length > 0;
  pi.on("before_agent_start", async (event) => {
    const { cases, fallback } = await routing();
    const enabled = cases.length > 0 || Boolean(fallback);
    // Keep the ordinary declaration unchanged until a profile exposes named cases.
    if (hasCases !== (cases.length > 0)) {
      hasCases = cases.length > 0;
      registerSubagent(enabled);
    }
    const active = pi.getActiveTools();
    if (enabled && !active.includes("subagent")) pi.setActiveTools([...active, "subagent"]);
    else if (!enabled && active.includes("subagent")) pi.setActiveTools(active.filter((tool) => tool !== "subagent"));
    event.systemPromptOptions.sections ??= {};
    if (!cases.length) {
      delete event.systemPromptOptions.sections.armetiq_agent_cases;
      return;
    }
    event.systemPromptOptions.sections.armetiq_agent_cases = [
      "Before doing the user's work, compare its parts with the configured cases below. Delegate matching work with subagent using the best matching case's exact name, even if the user did not ask you to delegate. Do not do that work first yourself.",
      fallback ? "For work that does not match a case, use the normal delegation rules and omit case if delegating." : "Default delegation is off; handle unmatched work yourself.",
      "Wait for the worker's report. When attributing its findings, use the exact case name shown in the report, not a generic role or a person named in its sources. To continue a worker by id, omit case.",
      ...cases.map(({ name, description }) => `- ${JSON.stringify(name)}: ${JSON.stringify(description)}`),
    ].join("\n");
  });
  const subagents = new Map();
  const roster = rosterWriter(subagents);
  let nextId = 1;
  let closed = false;
  const deliver = reportDelivery(pi, {
    working: () => [...subagents.values()].some((sub) => sub.status === "working"),
    stopAll: () => {
      for (const sub of subagents.values()) {
        if (sub.status === "working" || sub.status === "waiting") sub.controller.abort();
      }
    },
  });

  const setStatus = (sub, status) => {
    sub.status = status;
    roster.write();
    sub.updates.flush();
  };
  const report = (sub, status, content, text) => {
    if (status !== "waiting") finishWorkerUsage(sub);
    sub.finishedAt = Date.now();
    setStatus(sub, status);
    const { callId, attemptId } = sub.assignment;
    const { usage: _usage, ...run } = snapshot(sub);
    deliver({ status, content, details: { callId, attemptId, subagent: durableWorker(run), report: { status, text, durationMs: Date.now() - sub.startedAt } } });
  };

  const markWorking = (sub, assignment) => {
    sub.assignment = { callId: assignment.callId, attemptId: assignment.attemptId, queuedAt: assignment.queuedAt };
    sub.userAnswers = [];
    sub.startedAt = Date.now();
    sub.lastProgressAt = undefined;
    sub.finishedAt = undefined;
    sub.usage = undefined;
    setStatus(sub, "working");
  };
  const queued = (sub, next) => sub.followUps.length ? `\n\nQueued follow-ups: ${sub.followUps.length}. ${next}` : "";
  const runNext = (sub) => {
    const next = sub.followUps.shift();
    if (next) launch(sub, next);
  };

  // A question pauses this turn; only after it ends can a queued task start a new one.
  const launch = (sub, assignment) => {
    const { task, ctx, initial } = assignment;
    sub.ui = ctx.ui;
    record(sub, "orchestrator", task);
    if (!task.startsWith("Question from subagent ")) {
      sub.task = task;
      nameSubagent(sub, task, ctx);
    }
    sub.controller = new AbortController();
    const { signal } = sub.controller;
    markWorking(sub, assignment);
    const answers = () => (sub.userAnswers.length ? `\n\nThe user answered the subagent's questions:\n${sub.userAnswers.join("\n")}` : "");
    const begin = async () => {
      if (!sub.started) {
        await sub.worker.request({ type: "set_model", provider: sub.model.provider, modelId: sub.model.id });
        const { levels } = (await sub.worker.request({ type: "get_available_thinking_levels" })) ?? {};
        const level = sub.efforts.find((effort) => Array.isArray(levels) && levels.includes(effort));
        if (level) await sub.worker.request({ type: "set_thinking_level", level });
        const state = await sub.worker.request({ type: "get_state" });
        if (sub.caseName && (!level || state?.thinkingLevel !== level)) {
          sub.worker.close(`Configured reasoning effort ${JSON.stringify(sub.efforts[0])} is unavailable. No task was run. Try another case.`);
          return;
        }
        sub.started = true;
        sub.effort = state?.thinkingLevel;
        sub.updates.flush();
      }
      signal.throwIfAborted();
      const data = await sub.worker.request({ type: "prompt", message: initial ? `Subagent ${sub.id} assignment:\n${task}` : task });
      if (data?.disposition === "handled") throw new Error("The subagent did not start its task.");
    };
    runTurn(sub, begin, signal, ({ question, to }) => {
      const backlog = queued(sub, "These will wait until the question is answered and the task ends.");
      report(sub, "waiting", `${workerLabel(sub)} paused with a question:\n${question}${answers()}\n\n${relayAdvice(sub, to, subagents)}${backlog}`, to ? `To subagent ${to}: ${question}` : question);
    }).then(async (answer) => {
      await settleName(sub, signal);
      signal.throwIfAborted();
      const assignment = sub.task.replace(/\s+/g, " ").slice(0, 160);
      const next = queued(sub, "The next starts automatically. Wait for its separate report; do not resend.") || `\n\nInclude this result with your other findings in a standalone final answer when all work is done. Do not send acknowledgments to workers.`;
      report(sub, "finished", `${workerLabel(sub)} finished:\nAssignment: ${assignment}\n\n${answer}${answers()}${next}`, answer);
      runNext(sub);
    }).catch((error) => {
      if (closed) return;
      const stopped = signal.aborted;
      const reason = stopped ? "The subagent was stopped. Any running command may have changed the checkout." : problem(error);
      if (stopped) sub.worker.close(reason);
      const ended = stopped || Boolean(sub.worker.error);
      const backlog = queued(sub, ended ? "They were not run." : "The next starts automatically.");
      if (ended) {
        sub.followUps.length = 0;
        subagents.delete(sub.id);
      }
      sub.question = undefined;
      record(sub, "error", reason);
      const label = sub.caseName ? workerLabel(sub) : `Subagent ${sub.id}`;
      report(sub, stopped ? "stopped" : "failed", `${label}: ${reason}${backlog}`, `${reason}${backlog}`);
      if (!ended) runNext(sub);
    });
  };

  // Sibling calls run concurrently, so new workers are numbered here, in the order the model wrote them.
  const reservedIds = new Map();
  pi.on("message_end", ({ message: sent }) => {
    if (sent.role !== "assistant") return;
    for (const block of sent.content ?? []) {
      if (block.type === "toolCall" && block.name === "subagent" && !block.arguments?.id) reservedIds.set(block.id, String(nextId++));
    }
  });
  pi.on("session_shutdown", () => {
    closed = true;
    reservedIds.clear();
    for (const sub of subagents.values()) {
      sub.updates.cancel();
      finishWorkerUsage(sub);
      sub.update = undefined;
      sub.followUps.length = 0;
      sub.controller.abort();
      sub.worker.close();
    }
    subagents.clear();
    roster.write();
  });

  const registerSubagent = (enabled) => pi.registerTool({
    name: "subagent",
    label: "Subagent",
    exposure: "model-only",
    defaultActive: enabled,
    description: "Delegate independent investigations. Workers get workspace tools, not chat history. Reuse id for answers or queued follow-ups. Every call sends work; never poll.",
    promptSnippet: "Delegate a task to a background subagent, or answer a subagent's question",
    promptGuidelines: ["Delegate when asked or for substantial independent work. For two or more unrelated investigations, start a worker before local lookups. Investigate your own part in parallel. Keep single lookups and tightly coupled work local. Give each worker one task with objective, sources, constraints, owned files and expected evidence. Start independent workers together. Never edit their files while they work. Answer blocking questions, relay peer questions and verify unsupported claims. End your turn to wait. Reports resume it automatically. After all reports arrive, give one consolidated answer. Reuse a worker for similar work only when its context helps."],
    parameters: Type.Object({
      task: Type.String({ minLength: 1, maxLength: 16_000, description: "The task, your answer to its question, or a follow-up" }),
      id: Type.Optional(Type.String({ minLength: 1, maxLength: 20, description: "Continue this subagent instead of starting a new one" })),
      ...(hasCases ? { case: Type.Optional(Type.String({ minLength: 1, description: "Exact configured case name for a new worker" })) } : {}),
    }),
    async execute(callId, { task, id, case: caseName }, signal, _onUpdate, ctx) {
      let sub = id ? subagents.get(id) : undefined;
      const newId = id ? undefined : (reservedIds.get(callId) ?? String(nextId++));
      reservedIds.delete(callId);
      if (closed || signal?.aborted) return result("The subagent call was cancelled before it could be accepted.", {}, true);
      if (id && caseName) return result("Omit case when continuing a subagent by id.", {}, true);
      if (id && !sub) return result(`Subagent ${id} is not available in this Pi engine session. IDs from earlier engine sessions cannot be reused. Known IDs in this session: ${[...subagents.keys()].join(", ") || "none"}. If you still need the work, call subagent without an id and include the task and any relevant prior findings. No replacement was started.`, {}, true);
      if (sub?.controller.signal.aborted) return result(`Subagent ${id} was stopped. No follow-up was accepted.`, {}, true);
      if (sub?.worker.error) {
        subagents.delete(sub.id);
        roster.write();
        return result(`Subagent ${sub.id} has stopped: ${sub.worker.error} This worker cannot be resumed. If you still need the work, call subagent without an id and include the task and any relevant prior findings. No replacement was started.`, {}, true);
      }
      if (!sub) {
        const { cases, fallback } = await routing();
        const saved = caseName ? cases.find(({ name }) => name === caseName) : fallback;
        if (!saved) {
          if (caseName) return result("That subagent case is not configured for this session.", {}, true);
          return result(cases.length ? "Default delegation is off. Choose a configured case for this task." : "Subagents are disabled for this session.", {}, true);
        }
        const preferred = ctx.modelRegistry.getAvailable().find((item) => item.provider === saved.provider && item.id === saved.id);
        if (caseName && !preferred) {
          const recovery = fallback ? "Try another case or omit case to use the default subagent." : "Choose another case or handle the task yourself.";
          return result(`The model for subagent case ${JSON.stringify(caseName)} is no longer available. ${recovery}`, {}, true);
        }
        // Automatic, or a preferred default model that is no longer connected, uses this session's model.
        const model = preferred ?? ctx.model;
        if (!model) return result("No model is selected for the subagent. Pick one in Settings, under Providers.", {}, true);
        // Only default delegation inherits the session's reasoning effort.
        const efforts = caseName ? [saved.effort] : [saved.effort, pi.getThinkingLevel()].filter((level) => typeof level === "string");
        const args = await readJson(process.env.ARMETIQ_SUBAGENT_ARGS);
        if (!Array.isArray(args)) return result("Subagents are unavailable in this session. Start a new session and try again.", {}, true);
        if (closed || signal?.aborted) return result("The subagent call was cancelled before it could be accepted.", {}, true);
        sub = { id: newId, model, efforts, task, caseName, transcript: [], started: false, userAnswers: [], followUps: [], benchmarkWorker: true };
        const created = sub;
        sub.worker = new PiWorker({
          executable: join(process.env.ARMETIQ_PI_INSTALL ?? "", process.platform === "win32" ? "pi.exe" : "pi"),
          args: [...args, "--no-session"],
          cwd: ctx.cwd,
          env: {
            ...process.env, ARMETIQ_SUBAGENT_ROLE: "worker", ARMETIQ_SUBAGENT_ID: sub.id, ARMETIQ_SUBAGENT_ROSTER: roster.file,
            ARMETIQ_SUBAGENT_CASE_SPEED: saved.speed,
          },
          onRecord: (event) => onWorkerRecord(created, event),
        });
        subagents.set(sub.id, sub);
        sub.updates = workerUpdates(() => publishWorker(created.ui, snapshot(created)));
        sub.update = () => {
          created.lastProgressAt = Date.now();
          created.updates.schedule();
        };
      }
      const assignment = { task, ctx, initial: !id, callId, attemptId: randomUUID(), queuedAt: Date.now() };
      const busy = sub.status === "working";
      const pending = sub.question;
      const action = !id ? "started" : pending ? "answered" : "followed-up";
      let lead;
      if (busy) {
        sub.followUps.push(assignment);
        lead = `Subagent ${sub.id} accepted your follow-up. It starts automatically after current work; wait for both reports without resending`;
      } else if (pending) {
        sub.ui = ctx.ui;
        sub.question = undefined;
        record(sub, "orchestrator", task);
        markWorking(sub, assignment);
        sub.worker.send({ type: "extension_ui_response", id: pending.id, value: task });
        lead = `Subagent ${sub.id} is working on your answer`;
      } else {
        launch(sub, assignment);
        lead = id ? `Subagent ${sub.id} is working on your follow-up` : `${workerLabel(sub)} started`;
      }
      return result(`${lead}. Reports resume your turn automatically. Once your own work is done, stop calling tools; do not repeat actions while waiting.`, {
        action, attemptId: assignment.attemptId, subagent: { id: sub.id, name: sub.name, model: sub.model.name, transcript: [], caseName: sub.caseName },
      });
    },
  });
  registerSubagent(hasCases || Boolean(initial.fallback));
}
