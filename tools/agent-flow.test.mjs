import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { resolveFlowRoutes, runAgentRoute } from "../src-tauri/src/agent-flow.js";
import { PiWorker } from "../src-tauri/src/pi-rpc-worker.js";

test("routes expose only explicitly assigned workers, not validators, old stages, or cyclic routes", () => {
  const cases = ["Design", "Technical", "Shared", "Unselected", "Cycle"].map((name) => ({ name }));
  const flow = { routes: [
    { agent: "Design", validators: ["Shared"] }, { agent: "Technical", validators: ["Shared"] },
    { agent: "Cycle", validators: ["Cycle"] }, { agent: "Unselected", validators: ["Missing"] },
  ] };
  assert.deepEqual([...resolveFlowRoutes(flow, cases)], [["Design", [cases[2]]], ["Technical", [cases[2]]]]);
  assert.equal(resolveFlowRoutes({ stages: [["Design"]] }, cases).size, 0);
});

test("validation stops after a failure or interruption and retains the original worker report", async () => {
  const flow = { runId: "route", agent: "Design", name: "Design", stage: 1, stages: 3 };
  const report = (stageFlow, text, status) => ({ status, content: text, details: { subagent: { flow: stageFlow }, report: { text } } });
  const validators = [{ name: "Check" }, { name: "Final check" }];
  for (const cancelled of [false, true]) {
    const reports = await runAgentRoute({ task: "Review copy", validators, interrupted: () => cancelled,
      workerReport: report(flow, "Original output", "finished"),
      reviseWorker: () => assert.fail("A failed or interrupted validation must not revise the worker."),
      startValidator(entry, task, metadata) {
        assert.equal(entry.name, "Check");
        assert.match(task, /Review copy[\s\S]*Original output/);
        assert.deepEqual(metadata.validates, ["Design"]);
        return report(metadata, "Unavailable", "failed");
      },
    });
    assert.equal(reports.length, cancelled ? 1 : 2);
    assert.equal(reports[0].details.report.text, "Original output");
    assert.equal(reports.at(-1).details.subagent.flow.handoff, "interrupted");
  }
});

test("unclear verdicts and exhausted revisions interrupt the route without advancing", async (t) => {
  const flow = { runId: "route", agent: "Design", name: "Design", stage: 1, stages: 4 };
  const finished = (stageFlow, text) => ({ status: "finished", content: text, details: { subagent: { flow: stageFlow }, report: { text } } });
  for (const [name, verdict, expectedRevisions] of [
    ["unparseable verdict", "Looks correct.\nAPPROVE", 0],
    ["repeated rejection", "REVISE\nCite the source for the claimed figure.", 3],
  ]) {
    await t.test(name, async () => {
      let checks = 0;
      let revisions = 0;
      const reports = await runAgentRoute({
        task: "Review copy", validators: [{ name: "Check" }, { name: "Final check" }], next: "Publish",
        workerReport: finished(flow, "Original output"), interrupted: () => false,
        startValidator(entry, _task, metadata) {
          assert.equal(entry.name, "Check", "The next validator must not run.");
          assert.ok(++checks <= expectedRevisions + 1, "Validation must not perform an extra check.");
          return finished(metadata, verdict);
        },
        reviseWorker(feedback) {
          assert.ok(++revisions <= expectedRevisions, "The worker must not perform an extra revision.");
          assert.match(feedback, /Cite the source for the claimed figure\./);
          return finished(flow, `Revision ${revisions}`);
        },
      });
      assert.equal(checks, expectedRevisions + 1);
      assert.equal(revisions, expectedRevisions);
      const last = reports.at(-1);
      assert.equal(last.status, "failed");
      assert.equal(last.details.report.status, "failed");
      assert.equal(last.details.subagent.flow.handoff, "interrupted", "The next agent must not run.");
    });
  }
});

test("validator report filters narrow context without dropping reports for the orchestrator", async () => {
  const validators = [{ name: "Audit" }, { name: "Review", dependsOn: ["Audit"] }, { name: "Independent", dependsOn: [] }];
  const prompts = new Map();
  const report = (flow, text) => ({ status: "finished", content: text, details: { subagent: { flow }, report: { text } } });
  const reports = await runAgentRoute({ task: "Review configuration", validators, interrupted: () => false,
    workerReport: { ...report({ name: "Build", agent: "Build", stages: 4 }, "Build evidence"), reviewContext: "edit: app.js; Q: Target? A: Desktop" },
    reviseWorker: () => assert.fail("An approval must not revise the worker."),
    startValidator(entry, task, metadata) {
      prompts.set(entry.name, task);
      return report(metadata, `APPROVE\n${entry.name} evidence`);
    },
  });
  for (const prompt of prompts.values()) assert.match(prompt, /edit: app\.js; Q: Target\? A: Desktop/);
  assert.match(prompts.get("Audit"), /Build evidence/);
  assert.match(prompts.get("Review"), /Audit evidence/);
  assert.doesNotMatch(prompts.get("Review"), /Build evidence/);
  assert.doesNotMatch(prompts.get("Independent"), /Assignment reports/);
  assert.equal(reports.length, 4);
});

const provider = "agent-flow-fixture";
const validatorProvider = "agent-flow-validator-fixture";
const fixture = `import { appendFileSync, writeFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
const cost = {input:0,output:0,cacheRead:0,cacheWrite:0};
const usage = {...cost,totalTokens:0,cost:{...cost,total:0}};
export default function(pi) {
  pi.on("before_agent_start", (event, ctx) => {
    if (ctx.model?.id === "root") writeFileSync(new URL("./orchestrator.pid", import.meta.url), String(process.pid));
    if (ctx.model?.id === "technical" && /Find technical evidence|Revisit the prior finding/.test(event.prompt ?? "")) {
      appendFileSync(new URL("./worker-runs.jsonl", import.meta.url), JSON.stringify({pid:process.pid, session:ctx.sessionManager.getSessionId()}) + "\\n");
    }
    if (ctx.model?.id !== "root" && /Revise the release note|Restore the supported figure|Release note: (?:98|73) items/.test(event.prompt ?? "")) {
      appendFileSync(new URL("./revision-runs.jsonl", import.meta.url), JSON.stringify({
        model:ctx.model?.id, id:process.env.ARMETIQ_SUBAGENT_ID, session:ctx.sessionManager.getSessionId(),
      }) + "\\n");
    }
    if (ctx.model?.id === "design" && event.prompt?.includes("Cancel waiting flow")) {
      ctx.ui.notify("Offline flow worker entered its Pi run");
    }
  });
  for (const [provider, roles] of ${JSON.stringify([[provider, ["root", "design", "technical", "unused", "helper", "publish"]], [validatorProvider, ["check", "review"]]])}) {
    pi.registerProvider(provider, {baseUrl:"http://127.0.0.1:1",apiKey:"offline-fixture-only",api:provider,
      models:roles.map(id => ({id,name:id,reasoning:false,input:["text"],cost,contextWindow:32000,maxTokens:1000})), streamSimple});
  }
  function streamSimple(model, context) {
    const {messages} = context;
    const user = JSON.stringify(messages.findLast(message => message.role === "user")?.content);
    const text = (value) => ({type:"text",text:value});
    const call = (id, task, route) => ({type:"toolCall",id,name:"subagent",arguments:{task,...route}});
    const results = messages.filter(message => message.role === "toolResult");
    const allReports = JSON.stringify(messages.filter(message => message.role === "user" || message.role === "custom").map(message => message.content));
    const content = [];
    if (model.id === "root") {
      if (allReports.includes("Design evidence 42") && !allReports.includes("Design second check complete")) throw new Error("Primary result reached the orchestrator before validation finished.");
      const calls = new Set(results.map(result => result.toolCallId));
      const name = (id) => !calls.has(id);
      const request = messages.findLast(({ role, content }) => role === "user" && /"text":"(?:Thanks|Cancel waiting flow|Check validation failure|Choose the design and technical branches|Revise the release note|Revisit the prior finding)"/.test(JSON.stringify(content)));
      if (JSON.stringify(request)?.includes("Thanks")) {
        content.push(text("You're welcome."));
      } else if (JSON.stringify(request)?.includes("Revisit the prior finding")) {
        if (name("reopen")) {
          const started = results.find(result => result.toolCallId === "tech");
          const id = JSON.stringify(started.content).match(/Subagent (\\d+) /)?.[1];
          content.push(call("reopen", "Revisit the prior finding", {id}));
        } else content.push(text(allReports.includes("Restored technical evidence 73") ? "Prior finding restored." : "Waiting for restored evidence."));
      } else if (JSON.stringify(request)?.includes("Cancel waiting flow")) {
        if (name("cancel")) content.push(call("cancel", "Cancel waiting flow", {case:"Design"}));
        else content.push(text("Waiting for the worker."));
      } else if (JSON.stringify(request)?.includes("Check validation failure")) {
        if (name("failure")) content.push(call("failure", "Reject in review", {case:"Technical"}));
        else if (allReports.includes("Unverified draft 98") && allReports.includes("route was interrupted")) content.push(text("Validation failed, but the original result is available."));
        else content.push(text("Waiting for failed validation."));
      } else if (JSON.stringify(request)?.includes("Revise the release note")) {
        if (name("revise")) content.push(call("revise", "Revise the release note", {case:"Revision"}));
        else content.push(text(allReports.includes("Published the corrected note") ? "Release route finished." : "Waiting for publication."));
      } else if (name("design")) {
        if (!JSON.stringify(context).includes("Validate every subagent result") || !JSON.stringify(context).includes("original worker via subagent")) throw new Error("Missing orchestrator review step.");
        if (!JSON.stringify(context).includes("Evidence hint: if you need findings from")) throw new Error("Legacy dependency hint was not sent to the orchestrator.");
        content.push(call("design", "Find design evidence", {case:"Design"}), call("tech", "Find technical evidence", {case:"Technical"}),
          call("bad", "Do not directly launch validators", {case:"Shared validator"}), call("helper", "Optional assistance"), call("over-cap", "Do not run"));
      } else if (allReports.includes("paused with a question") && name("answer")) {
        const validatorId = allReports.match(/Subagent (\\d+) \\(check;[^)]*\\) paused with a question/)?.[1];
        content.push(call("answer", "Use scope 42", {id:validatorId}));
      } else if (name("follow-up")) {
        const started = results.find(result => result.toolCallId === "tech");
        const id = JSON.stringify(started.content).match(/Subagent (\\d+) /)?.[1];
        content.push(call("follow-up", "Follow up on the same technical worker", {id}));
      } else if (["Design evidence 42", "Design validation complete", "Design second check complete", "Technical evidence 73", "Technical validation complete", "Technical follow-up 81", "Technical follow-up validated"].every(fragment => allReports.includes(fragment))) {
        content.push(text("Consolidated validated results."));
      } else content.push(text("Waiting for route results."));
    } else if (model.id === "design" && user?.includes("Cancel waiting flow")) {
      return createAssistantMessageEventStream();
    } else if (model.id === "design") {
      if (!results.length) content.push(call("stage-helper", "Check evidence"), call("stage-over-cap", "Do not run"));
      else content.push(text(allReports.includes("Stage helper finished") ? "Design evidence 42" : "Waiting for helper."));
    } else if (model.id === "technical") {
      if (user.includes("Restore the supported figure")) {
        if (!messages.some(message => message.role === "assistant" && JSON.stringify(message.content).includes("Release note: 98 items"))) throw new Error("Revision lost the original worker's assistant history.");
        content.push(text("Release note: 73 items"));
      } else if (user.includes("Revise the release note")) {
        content.push(text("Release note: 98 items"));
      } else if (user.includes("Revisit the prior finding")) {
        const prior = messages.some(message => message.role === "assistant" && JSON.stringify(message.content).includes("Technical evidence 73"));
        content.push(text(prior ? "Restored technical evidence 73" : "Prior assistant evidence is missing"));
      } else content.push(text(user.includes("Reject in review") ? "Unverified draft 98" : user.includes("Follow up") ? "Technical follow-up 81" : "Technical evidence 73"));
    } else if (model.id === "check" || model.id === "review") {
      if (!user.includes("Investigate only concrete gaps") || !user.includes("Observed file targets")) throw new Error("Missing targeted validation context.");
      if (model.provider !== ${JSON.stringify(validatorProvider)}) throw new Error("Wrong validator provider.");
      if (pi.getActiveTools().includes("subagent")) throw new Error("Validator unexpectedly has optional helpers.");
      if (user.includes("Unverified draft 98")) throw new Error("Deliberately fail the validation.");
      if (user.includes("Release note: 73 items")) {
        if (!messages.some(message => message.role === "assistant" && JSON.stringify(message.content).includes("Restore the supported figure"))) throw new Error("Recheck lost the validator's prior verdict.");
        content.push(text("APPROVE\\nThe release note now uses the supported figure."));
      } else if (user.includes("Release note: 98 items")) {
        content.push(text("REVISE\\nRestore the supported figure of 73 items."));
      } else if (user.includes("Design evidence 42")) {
        if (user.includes("Technical evidence 73")) throw new Error("Design validator received technical evidence.");
        if (model.id === "review") {
          if (!user.includes("Use scope 42")) throw new Error("Missing earlier validator clarification.");
          if (!user.includes("Design validation complete")) throw new Error("Second validator ran before first review.");
          content.push(text("APPROVE\\nDesign second check complete"));
        } else if (!results.length) content.push({type:"toolCall",id:"question",name:"ask_orchestrator",arguments:{question:"Which scope?"}});
        else {
          if (!JSON.stringify(results).includes("Use scope 42")) throw new Error("Validator did not receive the orchestrator's answer.");
          content.push(text("APPROVE\\nDesign validation complete"));
        }
      } else {
        if (!user.includes("Technical evidence 73") && !user.includes("Technical follow-up 81")) throw new Error("Technical validator missing original evidence.");
        if (user.includes("Design validation complete")) throw new Error("Technical validator received design evidence.");
        content.push(text(user.includes("Technical follow-up 81") ? "APPROVE\\nTechnical follow-up validated" : "APPROVE\\nTechnical validation complete"));
      }
    } else if (model.id === "publish") {
      if (!user.includes("Revise the release note") || !user.includes("Release note: 73 items")) throw new Error("Configured next agent did not receive the request and revised output.");
      content.push(text("Published the corrected note"));
    } else if (model.id === "helper") {
      if (pi.getActiveTools().includes("subagent")) throw new Error("A leaf helper can delegate.");
      content.push(text(process.env.ARMETIQ_SUBAGENT_ID?.includes(".") ? "Stage helper finished" : "Root helper finished"));
    } else throw new Error("Unselected route started.");
    const stream = createAssistantMessageEventStream();
    const stopReason = content.some(block => block.type === "toolCall") ? "toolUse" : "stop";
    const message = {role:"assistant",content,api:model.api,provider:model.provider,model:model.id,usage,stopReason,timestamp:Date.now()};
    queueMicrotask(() => {stream.push({type:"done",reason:stopReason,message}); stream.end();});
    return stream;
  }
}`;

const install = process.env.ARMETIQ_PI_INSTALL;
test("real Pi runs selected routes, revises rejected work, and hands approval to the configured next agent", { skip: !install && "ARMETIQ_PI_INSTALL is not set" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "armetiq-agent-flow-"));
  t.after(() => rm(root, { force: true, recursive: true, maxRetries: 15, retryDelay: 100 }));
  const extension = join(root, "provider.js");
  const argsFile = join(root, "args.json");
  const agentDir = join(root, "agent");
  const subagent = fileURLToPath(new URL("../src-tauri/src/subagent.js", import.meta.url));
  const engineArgs = ["--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates", "--agent-dir", agentDir, "-e", extension, "-e", subagent];
  const target = (id, selectedProvider = provider) => ({ provider: selectedProvider, id, effort: "off", speed: "default" });
  const helper = { ...target("helper"), max: 1 };
  const profile = {
    id: "fixture", name: "Fixture", orchestrator: { ...target("root"), subagent: helper },
    cases: [
      { ...target("design"), name: "Design", description: "Design", subagent: helper },
      { ...target("technical"), name: "Technical", description: "Investigate", dependsOn: ["Unselected"] },
      { ...target("unused"), name: "Unselected", description: "Must not run" },
      { ...target("technical"), name: "Revision", description: "Write the release note" },
      { ...target("publish"), name: "Publish", description: "Publish the release note" },
      { ...target("check", validatorProvider), name: "Shared validator", description: "Validate" },
      { ...target("review", validatorProvider), name: "Second validator", description: "Review validation" },
    ],
    flow: { routes: [
      { agent: "Design", validators: ["Shared validator", "Second validator"] },
      { agent: "Technical", validators: ["Shared validator"] },
      { agent: "Unselected", validators: [] },
      { agent: "Revision", validators: ["Shared validator"], next: "Publish" },
      { agent: "Publish", validators: [] },
    ] },
  };
  await Promise.all([
    writeFile(extension, fixture), writeFile(argsFile, JSON.stringify(engineArgs)),
    writeFile(join(root, "agent-profile.json"), JSON.stringify(profile)),
  ]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|comspec|path|pathext|temp|tmp|tmpdir|home|userprofile|localappdata)$/i.test(key)));
  Object.assign(env, { ARMETIQ_PI_INSTALL: install, ARMETIQ_SPEED_FILE: join(root, "speed.json"), ARMETIQ_SUBAGENT_ARGS: argsFile });
  const records = [];
  const entered = Promise.withResolvers();
  const storage = join(root, "orchestrator");
  const launch = (...sessionArgs) => new PiWorker({ executable: join(install, process.platform === "win32" ? "pi.exe" : "pi"),
    args: [...engineArgs, "--model", `${provider}/root`, "--session-dir", storage, ...sessionArgs], cwd: root, env, onRecord: (event) => {
      records.push(event);
      if (event.message === "Offline flow worker entered its Pi run") entered.resolve();
    } });
  let engine = launch();
  const timer = setTimeout(() => engine.close("Offline flow fixture timed out."), 25_000);
  const reports = () => records.flatMap(({ type, entry, message }) => {
    // Interrupted routes deliver a queued custom message on the next prompt.
    const report = type === "message_end" && message?.role === "custom" ? message : entry;
    return report?.customType === "armetiq-subagent" && report.details?.subagent?.flow ? [report.details] : [];
  });
  try {
    assert.equal(await engine.prompt("Choose the design and technical branches"), "Consolidated validated results.");
    const completed = reports().filter(({ report }) => report.status === "finished");
    const byAgent = (agent) => completed.filter(({ subagent }) => subagent.flow.agent === agent);
    const design = byAgent("Design");
    const technical = byAgent("Technical");
    assert.deepEqual(design.map(({ subagent: { flow } }) => [flow.stage, flow.stages, flow.name, flow.handoff]), [
      [1, 3, "Design", undefined], [2, 3, "Shared validator", undefined], [3, 3, "Second validator", "finished"],
    ]);
    assert.equal(new Set(design.map(({ subagent }) => subagent.flow.runId)).size, 1);
    assert.deepEqual(technical.map(({ subagent: { flow } }) => [flow.stage, flow.name, flow.handoff]), [
      [1, "Technical", undefined], [2, "Shared validator", "finished"], [1, "Technical", undefined], [2, "Shared validator", "finished"],
    ]);
    assert.equal(technical[0].subagent.id, technical[2].subagent.id);
    assert.notEqual(technical[0].subagent.flow.runId, technical[2].subagent.flow.runId);
    assert.notEqual(design[1].subagent.id, technical[1].subagent.id);
    assert.match(JSON.stringify(records), /accepted your follow-up/);
    assert.match(JSON.stringify(records), /That subagent case is not configured/);
    assert.match(JSON.stringify(records), /Root helper finished/);
    assert.match(JSON.stringify(design[0]), /This entry has reached its limit/);
    assert.equal(records.filter(({ type, message }) => type === "message_end" && message?.role === "toolResult" && JSON.stringify(message.content).includes("This entry has reached its limit")).length, 1);
    assert.equal(reports().some(({ subagent }) => subagent.caseName === "Unselected"), false);
    assert.equal(await engine.prompt("Thanks"), "You're welcome.");
    assert.equal(reports().length, completed.length + 1);

    const pending = engine.prompt("Cancel waiting flow");
    await Promise.race([entered.promise, pending.then(() => assert.fail("Flow settled before its waiting worker launched."))]);
    const cancelled = assert.rejects(pending, /aborted/);
    await engine.request({ type: "abort" });
    await cancelled;
    assert.equal(records.findLast(({ type }) => type === "agent_settled")?.aborted, true);
    assert.equal(await engine.prompt("Thanks"), "You're welcome.");
    const stopped = reports().at(-1);
    assert.equal(stopped.subagent.flow.handoff, "interrupted");
    assert.equal(stopped.report.status, "stopped");
    assert.equal(stopped.subagent.flow.stage, 1);

    assert.equal(await engine.prompt("Check validation failure"), "Validation failed, but the original result is available.");
    const [original, failed] = reports().slice(-2);
    assert.match(original.report.text, /Unverified draft 98/);
    assert.equal(failed.report.status, "failed");
    assert.equal(failed.subagent.flow.runId, original.subagent.flow.runId);
    assert.equal(failed.subagent.flow.handoff, "interrupted");

    const reportOffset = reports().length;
    assert.equal(await engine.prompt("Revise the release note"), "Release route finished.");
    const revision = reports().slice(reportOffset);
    assert.deepEqual(revision.map(({ subagent: { flow }, report }) => [flow.name, report.status, flow.handoff]), [
      ["Revision", "finished", undefined], ["Shared validator", "finished", undefined], ["Publish", "finished", "finished"],
    ]);
    assert.match(revision[0].report.text, /Release note: 73 items/);
    assert.match(revision[1].report.text, /The release note now uses the supported figure/);
    assert.match(revision[2].report.text, /Published the corrected note/);
    const turns = (await readFile(join(root, "revision-runs.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(turns.map(({ model }) => model), ["technical", "check", "technical", "check", "publish"]);
    assert.ok(turns[0].session);
    assert.equal(turns[0].id, String(revision[0].subagent.id));
    assert.deepEqual(turns[2], turns[0]);
    assert.ok(turns[1].session);
    assert.equal(turns[1].id, String(revision[1].subagent.id));
    assert.deepEqual(turns[3], turns[1]);

    const workerRuns = async () => (await readFile(join(root, "worker-runs.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    const [originalRun] = await workerRuns();
    const running = (pid) => {
      try { return process.kill(pid, 0); }
      catch (error) { if (error.code !== "ESRCH") throw error; return false; }
    };
    const waitForExit = async (pid, message) => {
      const deadline = Date.now() + 3000;
      while (running(pid) && Date.now() < deadline) await delay(25);
      assert.equal(running(pid), false, message);
    };
    await waitForExit(originalRun.pid, "The original worker must stop while the orchestrator stays open");
    const { sessionFile } = await engine.request({ type: "get_state" });
    const orchestratorPid = Number(await readFile(join(root, "orchestrator.pid"), "utf8"));
    engine.close();
    await waitForExit(orchestratorPid, "The original orchestrator must stop before reopening its chat");
    engine = launch("--session", sessionFile);
    assert.equal(await engine.prompt("Revisit the prior finding"), "Prior finding restored.");
    const resumedRun = (await workerRuns()).at(-1);
    assert.notEqual(resumedRun.pid, originalRun.pid);
    assert.equal(resumedRun.session, originalRun.session);
  } catch (error) {
    const trace = records.flatMap(({ type, entry, message, error: detail }) => {
      if (entry?.customType) return [`${entry.customType}: ${String(entry.content).slice(0, 250)}`];
      if (type === "message_end") return [`${message?.role}: ${JSON.stringify(message?.content)?.slice(0, 250)}`];
      if (typeof message === "string" && message.startsWith("armetiq-subagent:")) {
        const { id, status, flow } = JSON.parse(message.slice("armetiq-subagent:".length));
        return [`Worker ${id}: ${flow?.name || "helper"} ${status}`];
      }
      if (detail) return [String(detail)];
      return [];
    });
    throw new Error(trace.slice(-40).join("\n"), { cause: error });
  } finally {
    clearTimeout(timer);
    engine.close();
  }
});
