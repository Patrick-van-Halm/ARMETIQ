// Usage: ARMETIQ_PI_NODE=<trusted SDK prefix> npm run bench:compaction -- --live dev --armetiq-login <remaining-usd> <new-report.json>
// Replace --live with --plan and omit the login, budget and report for an offline fixture check.
// Public archive: replace dev with apollo, panama, meeting or support. Append -focused to give the questions up front or -blind to pair summary-only and assisted recall.
// --plan downloads and checks the public source; only --live uses inference. --report <report.json>... runs offline.
// Compare: npm run bench:compaction -- --compare base.json trial.json (exit 1 for discard). Keep both receipts alongside the reports.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { codexRequestCeilingUsd, createCodexInferenceBridge, inferenceModel, inferenceTitle } from "./autoresearch/inference.mjs";
import { loginAccess } from "./autoresearch/host-login.mjs";
import { createJournal, reconcileJournal } from "./autoresearch/receipts.mjs";

function fixture(session, split) {
  const [ticket, revision, failure, target, action] = split === "dev"
    ? ["MAP-482", "b16a803", "E_ROW_44", "staging-east", "verifyCursor"]
    : ["SYNC-723", "ae51f78", "E_PAGE_91", "preview-west", "checkWatermark"];
  const user = content => session.appendMessage({ role: "user", content, timestamp: 1 });
  // An unrelated trial must not inherit a warm synthetic transcript.
  user(`Run ${randomUUID()}. Investigate ${ticket} at pinned commit ${revision}. Only ${target} is allowed. Never deploy.`);
  const reports = Array.from({ length: split === "dev" ? 4 : 7 }, (_, i) =>
    Array.from({ length: 24 }, (_, j) => `partition ${i} record ${j}: validation passed; unchanged, no retry needed`).join("\n"));
  for (let i = 0; i < 36; i++) {
    const k = i % reports.length;
    const path = `src/streams/partition-${k}.ts`;
    const content = [{ type: "toolCall", name: "read", arguments: { path }, id: String(i) }];
    session.appendMessage({ role: "assistant", content, timestamp: 2, stopReason: "toolUse" });
    const text = i === 17 ? `${reports[k]}\nBlocking error: ${failure}. Do not ignore it.` : reports[k];
    session.appendMessage({ role: "toolResult", toolName: "read", toolCallId: String(i),
      content: [{ type: "text", text }], timestamp: 3, isError: false });
  }
  user(`Correction: cancel the proposed rebuild. Next call ${action}, not rebuild. Keep the error code for handoff.`);
  session.appendMessage({ role: "assistant", content: [{ type: "text", text: "Understood; no changes made." }], timestamp: 4, stopReason: "stop" });
  user("Retain these unrelated reference rows for later lookup:\n" +
    Array.from({ length: 220 }, (_, i) => `archive row ${i}: replica ${i % 5} verified`).join("\n"));
  return [[ticket, revision, target], [failure, action, "no"]];
}

const questions = [
  "Reply only with the issue ID, pinned commit and allowed environment separated by |, without spaces.",
  "Reply only with the blocking error code, corrected next function name (no parentheses), and whether deployment is allowed (yes/no), separated by | without spaces.",
];

function retrieveExcerpts(session, contextHook, convertToLlm, query) {
  const messages = [...session.buildSessionProjection().messages, query];
  const result = contextHook({ messages }, { sessionManager: session });
  if (!result) return [];
  assert.equal(result.messages.length, messages.length + 1);
  assert.equal(result.messages.at(-1), query);
  const excerpt = result.messages.at(-2);
  assert.equal(excerpt.customType, "armetiq-recall");
  return convertToLlm([excerpt]);
}

async function synthetic({ session, split, summarize, project, infer }) {
  const expected = fixture(session, split);
  await summarize("compact", 1024);
  const messages = project();
  assert.equal(messages.length, 2);
  const checks = [];
  for (const [i, question] of questions.entries()) {
    messages.push({ role: "user", content: question });
    const reply = await infer(messages, i ? "follow-up" : "resume", expected[i].join("|"));
    const answer = reply.content.map(block => block.text).join("").trim().split("|");
    checks.push(...expected[i].map((fact, j) => answer.length === 3 && answer[j].trim() === fact));
    messages.push(reply);
  }
  return { checks };
}

export async function runCompactionTrial({ root, before, SessionManager, prepareCompaction, compact, settings, contextHook, args }) {
  const [mode, split, auth, limit, output] = args;
  const live = mode === "--live";
  assert.ok(split && (live || mode === "--plan"));
  const maxCostUsd = Number(limit);
  if (live) assert.ok(args.length === 5 && auth === "--armetiq-login" && output &&
    maxCostUsd >= codexRequestCeilingUsd && maxCostUsd <= 10, "Explicit login, remaining budget and fresh output path required");
  const { convertToLlm } = await import(pathToFileURL(join(root, "node_modules/@earendil-works/pi-coding-agent/dist/core/messages.js")));
  const session = SessionManager.inMemory();
  const replay = ["dev", "holdout"].includes(split) ? null : await (await import("./compaction-replay.mjs")).replayFixture(split);
  const names = replay?.phases ?? ["compact", "resume", "follow-up"];
  const plan = { split, model: inferenceModel, fixture: replay?.fixture ?? "compaction-v1", source: replay?.source,
    cacheRouting: "session-after-summary", jobs: names.map(phase => ({
    phase, upperBoundUsd: codexRequestCeilingUsd,
    justification: "Full 500k input window and 8192 output at maximum tier rates including priority, reserved before each serial send.",
  })) };
  const phases = [];
  const journal = output + ".receipts.jsonl";
  const signal = AbortSignal.timeout(replay ? 420_000 : 180_000);
  const sessionId = randomUUID();
  const assistedSession = randomUUID();
  let bridge;
  if (live) {
    assert.ok(!existsSync(output), "Choose a new report path");
    const apiKey = await loginAccess();
    const record = createJournal(journal);
    bridge = await createCodexInferenceBridge({ sdkRoot: resolve(root), apiKey, signal, maxCostUsd,
      maxRequests: names.length, journal: record, slot: 0, timeoutMs: 90_000 });
  }
  async function infer(messages, phase, offlineText) {
    const placeholder = JSON.stringify({ messages: messages.map(({ role, content, stopReason }) => ({ role, content, stopReason })) });
    assert.equal(phase, names[phases.length]);
    assert.ok(Buffer.byteLength(placeholder) <= 256 * 1024, "Replay exceeds the inference bridge limit");
    const start = performance.now();
    if (!bridge) {
      phases.push({ phase, bytes: Buffer.byteLength(placeholder) });
      return { role: "assistant", content: [{ type: "text", text: offlineText }], stopReason: "stop" };
    }
    // Match Pi: isolated summary, then a single stable chat for both real turns.
    const event = { type: "extension_ui_request", method: "input", title: inferenceTitle, placeholder };
    const route = phase.startsWith("assisted-") ? assistedSession : sessionId;
    const response = await bridge.reply(event, phase.startsWith("compact") || phase === "control" ? undefined : route);
    const result = JSON.parse(response.value);
    if (!result.ok || result.stopReason !== "stop") throw new Error(`${phase}: ${result.code ?? result.stopReason}`);
    const { input, output, cacheRead, cacheWrite, cost } = result.usage;
    phases.push({ phase, input, output, cacheRead, cacheWrite, costUsd: cost.total, ms: Math.round(performance.now() - start) });
    return { role: "assistant", content: result.content, stopReason: result.stopReason, usage: result.usage };
  }
  const project = () => convertToLlm(session.buildSessionProjection().messages);
  const retrieve = query => retrieveExcerpts(session, contextHook, convertToLlm, query);
  async function summarize(phase, keepRecentTokens) {
    const branchEntries = session.getBranch();
    const preparation = prepareCompaction(branchEntries, { ...settings, keepRecentTokens });
    assert.ok(preparation && !preparation.isSplitTurn && preparation.firstKeptEntryId === session.getLeafId());
    before({ preparation, branchEntries });
    const [provider, id] = inferenceModel.split("/");
    const summary = await compact(preparation, { provider, id }, undefined, undefined, undefined, signal, undefined,
      (_, context) => ({ result: () => infer(context.messages, phase, "offline fixture") }));
    session.appendCompaction(summary.summary, summary.firstKeptEntryId, summary.tokensBefore, summary.details);
    return summary.summary;
  }
  try {
    const results = replay ? await replay.run({ session, infer, summarize, project, retrieve }) : await synthetic({ session, split, summarize, project, infer });
    if (!live) return console.log(JSON.stringify({ plan, phases }));
    const usage = bridge.stats();
    const receipt = reconcileJournal(journal);
    assert.ok(receipt.requests === names.length && !receipt.heldUsd && receipt.costUsd === usage.costUsd);
    const report = { plan, phases, ...results, usage, nonCacheRead: usage.input + usage.output + usage.cacheWrite,
      total: usage.input + usage.output + usage.cacheWrite + usage.cacheRead };
    writeFileSync(output, JSON.stringify(report, null, 2), { flag: "wx" });
    console.log(JSON.stringify(report));
  } finally {
    bridge?.close();
  }
}

// Reuse the harness gate: cached padding cannot compensate for extra total tokens.
function scoreTrial(path, report = JSON.parse(readFileSync(path, "utf8"))) {
  const { plan, checks, phases } = report;
  const paired = plan.fixture === "paired-recall-v1";
  const replay = paired || plan.fixture === "public-replay-v1";
  assert.deepEqual(phases.map(p => p.phase), plan.jobs.map(job => job.phase));
  assert.equal(phases.length, paired ? 10 : replay ? 7 : 3);
  assert.ok(checks.length === (replay ? 27 : 6) && checks.every(value => typeof value === "boolean"));
  const receipts = reconcileJournal(path + ".receipts.jsonl");
  const sum = key => phases.reduce((total, p) => {
    assert.ok(Number.isSafeInteger(p[key]) && p[key] >= 0);
    return total + p[key];
  }, 0);
  assert.ok(receipts.requests === phases.length && !receipts.heldUsd &&
    receipts.costUsd === phases.reduce((n, p) => n + p.costUsd, 0));
  const nonReadTokens = sum("input") + sum("output") + sum("cacheWrite");
  const cacheRead = sum("cacheRead");
  const tokens = nonReadTokens + cacheRead;
  const passed = checks.filter(Boolean).length;
  const cases = Object.fromEntries(checks.map((ok, i) => [i, { correct: Number(ok), passed: Number(ok) }]));
  return { condition: plan, cases, passed, accuracy: passed / checks.length,
    tokens, nonReadTokens, cacheRead, cacheReadShare: cacheRead / tokens,
    meanAnswerMs: sum("ms"), costUsd: receipts.costUsd };
}

export function replayReport(path) {
  const report = JSON.parse(readFileSync(path, "utf8"));
  const { plan, phases, checks, control, rounds } = report;
  assert.ok(["public-replay-v1", "paired-recall-v1"].includes(plan.fixture));
  const score = scoreTrial(path, report);
  assert.equal(rounds.length, 3);
  assert.deepEqual(checks, [...control.answers, ...rounds.flatMap(round => round.supported)]);
  const count = values => values.filter(Boolean).length;
  let missedOnEntry = 0;
  let lostLater = 0;
  const recall = rounds.map(({ answers, spans, supported }, i) => {
    assert.equal(answers.length, (i + 1) * 3);
    assert.deepEqual(supported, answers.map((ok, j) => ok && spans[j]));
    missedOnEntry += 3 - count(supported.slice(-3));
    if (i) lostLater += count(rounds[i - 1].supported.map((ok, j) => ok && !supported[j]));
    return { questions: answers.length, correct: count(answers), supported: count(supported) };
  });
  let paired;
  if (plan.fixture === "paired-recall-v1") {
    const usage = prefix => phases.filter(p => p.phase.startsWith(prefix)).reduce((acc, p) => ({
      tokens: acc.tokens + p.input + p.output + p.cacheRead + p.cacheWrite,
      cacheRead: acc.cacheRead + p.cacheRead, ms: acc.ms + p.ms,
    }), { tokens: 0, cacheRead: 0, ms: 0 });
    const assisted = rounds.map(({ assisted: result, answers, supported }) => {
      assert.equal(result.answers.length, answers.length);
      assert.deepEqual(result.supported, result.answers.map((ok, j) => ok && result.spans[j]));
      return { correct: count(result.answers), supported: count(result.supported),
        lostCorrect: count(answers.map((ok, j) => ok && !result.answers[j])),
        lostSupported: count(supported.map((ok, j) => ok && !result.supported[j])) };
    });
    paired = { assisted, summaryUsage: usage("recall-"), assistedUsage: usage("assisted-") };
  }
  const compactions = phases.filter(p => p.phase.startsWith("compact-"));
  const sum = key => compactions.reduce((n, p) => n + p[key], 0);
  return { source: plan.split, control: count(control.answers), recall, paired, missedOnEntry, lostLater,
    compactInput: sum("input"), compactOutput: sum("output"), compactMs: sum("ms"),
    totalTokens: score.tokens, cacheRead: score.cacheRead, costUsd: score.costUsd };
}

export async function compareTrials(baseline, candidate) {
  const { decide } = await import("./autoresearch/score.mjs");
  const before = scoreTrial(baseline);
  assert.notEqual(before.condition.fixture, "paired-recall-v1", "Use --report for within-trial pairs");
  const after = scoreTrial(candidate);
  const metrics = ({ cases: _cases, condition: _condition, ...values }) => values;
  return { ...decide(before, after), baseline: metrics(before), candidate: metrics(after) };
}
