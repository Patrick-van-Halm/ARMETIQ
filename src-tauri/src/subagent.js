import { renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Type } from "typebox";
import { reportDelivery } from "./background-reports.js";
import { PiWorker } from "./pi-rpc-worker.js";
import {
  nameSubagent, onWorkerRecord, problem, readJson, record, registerWorkerTools, result, runTurn, settleName,
} from "./subagent-runtime.js";

// The UI reads live worker snapshots from this notice.
const notifyPrefix = "armetiq-subagent:";
const updateGap = 250;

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
  status: sub.status, task: sub.task, startedAt: sub.startedAt, transcript: [...sub.transcript], caseName: sub.caseName,
});

const workerLabel = (sub) => `Subagent ${sub.id} (${sub.model.name}${sub.caseName ? `; case ${JSON.stringify(sub.caseName)}` : ""})`;

// Sends the worker's state to the UI, at most every `updateGap` unless the status changed.
function publish(sub, now = false) {
  clearTimeout(sub.timer);
  sub.timer = undefined;
  if (now) sub.ui?.notify(`${notifyPrefix}${JSON.stringify(snapshot(sub))}`);
  else sub.timer = setTimeout(() => publish(sub, true), updateGap);
}

function relayAdvice(sub, to, subagents) {
  const peer = to ? subagents.get(to) : undefined;
  if (!to) return `Answer it by calling subagent with id "${sub.id}" and your answer as task.`;
  if (!peer || peer.worker.error) return `It asks subagent ${to}, which has stopped. Answer it yourself by calling subagent with id "${sub.id}", or say the peer is unavailable.`;
  if (peer.question) return `It asks subagent ${to}, which is itself waiting for an answer. Answer subagent ${to} first, because your next message to it answers its question.`;
  return `It asks subagent ${to}. Call subagent with id "${to}" and a task that starts with "Question from subagent ${sub.id}:" followed by the question, then pass the reply to subagent ${sub.id} with id "${sub.id}".`;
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
  const deliver = reportDelivery(pi, {
    working: () => [...subagents.values()].some((sub) => sub.status === "working"),
    stopAll: () => {
      for (const sub of subagents.values()) if (sub.status === "working") sub.controller.abort();
    },
  });

  const setStatus = (sub, status) => {
    sub.status = status;
    roster.write();
    publish(sub, true);
  };
  const report = (sub, status, content, text) => {
    setStatus(sub, status);
    deliver({ status, content, details: { subagent: snapshot(sub), report: { status, text, durationMs: Date.now() - sub.startedAt } } });
  };

  // Runs one worker turn in the background and reports how it ended.
  const launch = (sub, begin) => {
    sub.userAnswers = [];
    sub.startedAt = Date.now();
    sub.controller = new AbortController();
    setStatus(sub, "working");
    const answers = () => (sub.userAnswers.length ? `\n\nThe user answered the subagent's questions:\n${sub.userAnswers.join("\n")}` : "");
    runTurn(sub, begin, sub.controller.signal).then(async (outcome) => {
      await settleName(sub);
      if (outcome.answer !== undefined) {
        const assignment = sub.task.replace(/\s+/g, " ").slice(0, 160);
        return report(sub, "finished", `${workerLabel(sub)} finished:\nAssignment: ${assignment}\n\n${outcome.answer}${answers()}\n\nSend a follow-up with id "${sub.id}" if needed in this Pi engine session. After an engine restart, omit the id and include the context the new worker needs.`, outcome.answer);
      }
      const { question, to } = outcome.question;
      report(sub, "waiting", `${workerLabel(sub)} paused with a question:\n${question}${answers()}\n\n${relayAdvice(sub, to, subagents)}`, to ? `To subagent ${to}: ${question}` : question);
    }, (error) => {
      const stopped = sub.controller.signal.aborted;
      if (sub.worker.error) subagents.delete(sub.id);
      record(sub, "error", problem(error));
      const label = sub.caseName ? workerLabel(sub) : `Subagent ${sub.id}`;
      report(sub, stopped ? "stopped" : "failed", `${label}: ${problem(error)}`, problem(error));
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
    for (const sub of subagents.values()) {
      clearTimeout(sub.timer);
      sub.worker.close();
    }
    subagents.clear();
  });

  const registerSubagent = (enabled) => pi.registerTool({
    name: "subagent",
    label: "Subagent",
    exposure: "model-only",
    defaultActive: enabled,
    description: "Start a subagent in the background on a self-contained task, or continue one by id to answer its question or follow up. Returns at once; its report arrives later as a message. It has your workspace tools, possibly on another model, but not this conversation, so include every detail it needs. Relay its questions for you or another subagent.",
    promptSnippet: "Delegate a task to a background subagent, or answer a subagent's question",
    promptGuidelines: ["Delegate when asked or for substantial independent work. Give each worker exactly one task with its objective, sources, constraints, the files it owns and expected evidence. Start independent workers together, then keep working on your own part; never edit files a running worker owns. When you need a report to continue, end your turn: you resume when it arrives, and the run stays open until every working subagent reports. Answer blocking questions on that task. For a later task, reuse the worker only if it is similar and its prior context helps; otherwise start fresh. Do small or tightly coupled work yourself. Relay peer questions and verify unsupported claims."],
    parameters: Type.Object({
      task: Type.String({ minLength: 1, maxLength: 16_000, description: "The task, your answer to its question, or a follow-up" }),
      id: Type.Optional(Type.String({ minLength: 1, maxLength: 20, description: "Continue this subagent instead of starting a new one" })),
      ...(hasCases ? { case: Type.Optional(Type.String({ minLength: 1, description: "Exact configured case name for a new worker" })) } : {}),
    }),
    async execute(callId, { task, id, case: caseName }, _signal, _onUpdate, ctx) {
      let sub = id ? subagents.get(id) : undefined;
      const newId = id ? undefined : (reservedIds.get(callId) ?? String(nextId++));
      reservedIds.delete(callId);
      if (id && caseName) return result("Omit case when continuing a subagent by id.", {}, true);
      if (id && !sub) return result(`Subagent ${id} is not available in this Pi engine session. IDs from earlier engine sessions cannot be reused. Known IDs in this session: ${[...subagents.keys()].join(", ") || "none"}. If you still need the work, call subagent without an id and include the task and any relevant prior findings. No replacement was started.`, {}, true);
      if (sub?.status === "working") return result(`Subagent ${id} is still working. Its report arrives as a message; continue other work, or end your turn to wait for it.`, {}, true);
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
        sub = { id: newId, model, efforts, task, caseName, transcript: [], started: false, userAnswers: [] };
        const created = sub;
        sub.worker = new PiWorker({
          executable: join(process.env.ARMETIQ_PI_INSTALL ?? "", process.platform === "win32" ? "pi.exe" : "pi"),
          args: [...args, "--no-session"],
          cwd: ctx.cwd,
          env: {
            ...process.env, ARMETIQ_SUBAGENT_ROLE: "worker", ARMETIQ_SUBAGENT_ID: sub.id, ARMETIQ_SUBAGENT_ROSTER: roster.file,
            ARMETIQ_SUBAGENT_CASE_SPEED: caseName ? saved.speed : undefined,
          },
          onRecord: (event) => onWorkerRecord(created, event),
        });
        subagents.set(sub.id, sub);
      }
      const worker = sub;
      worker.ui = ctx.ui;
      worker.update = () => publish(worker);
      record(worker, "orchestrator", task);
      const pending = worker.question;
      // Answers and relayed peer questions continue the current task, so only new work renames it.
      if (!pending && !task.startsWith("Question from subagent ")) nameSubagent(worker, task, ctx);
      worker.question = undefined;
      launch(worker, pending
        ? async () => worker.worker.send({ type: "extension_ui_response", id: pending.id, value: task })
        : async () => {
            if (!worker.started) {
              await worker.worker.request({ type: "set_model", provider: worker.model.provider, modelId: worker.model.id });
              const { levels } = (await worker.worker.request({ type: "get_available_thinking_levels" })) ?? {};
              const level = worker.efforts.find((effort) => Array.isArray(levels) && levels.includes(effort));
              if (level) await worker.worker.request({ type: "set_thinking_level", level });
              const state = await worker.worker.request({ type: "get_state" });
              if (worker.caseName && (!level || state?.thinkingLevel !== level)) {
                worker.worker.close(`Configured reasoning effort ${JSON.stringify(worker.efforts[0])} is unavailable. No task was run. Try another case.`);
                return;
              }
              worker.started = true;
              worker.effort = state?.thinkingLevel;
              publish(worker, true);
            }
            const data = await worker.worker.request({ type: "prompt", message: id ? task : `Subagent ${worker.id} assignment:\n${task}` });
            if (data?.disposition === "handled") throw new Error("The subagent did not start its task.");
          });
      const action = !id ? "started" : pending ? "answered" : "followed-up";
      const lead = action === "started" ? `${workerLabel(worker)} started` : `Subagent ${worker.id} is working on your ${action === "answered" ? "answer" : "follow-up"}`;
      return result(`${lead}. Its report arrives as a message when it finishes or asks something; keep working meanwhile, or end your turn to wait.`, {
        action, subagent: { id: worker.id, name: worker.name, model: worker.model.name, transcript: [], caseName: worker.caseName },
      });
    },
  });
  registerSubagent(hasCases || Boolean(initial.fallback));
}
