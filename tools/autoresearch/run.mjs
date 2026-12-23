import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { inventory, packs, rounds } from "./catalog.mjs";
import { loadExercises } from "./polyglot.mjs";
import { researchVersions } from "./research.mjs";
import { attempt, plan } from "./harness.mjs";
import { finalist, regressionGuard, screen } from "./screening.mjs";
import { decide, measure, measureScreen } from "./score.mjs";
import { installation } from "./sandbox-runtime.mjs";
import { createJournal, reconcileJournal } from "./receipts.mjs";
import { loginAccess } from "./host-login.mjs";
import { createCodexInferenceBridge, createTrialBudget } from "./inference.mjs";
import { coverage } from "./tools/index.mjs";

const print = value => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
const readLines = path => readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
const help = `npm run --silent bench:tools -- <command>
  --list                                       Show public cases offline
  --coverage                                   Count positive, holdout and avoidance cases per tool
  sandboxed [--screen]                         Offline Windows controls or adaptive throughput comparison
  plan dev|holdout [extensions-dir] [model]     Print an offline plan; --execution sandboxed for Windows
  trial dev|holdout <dir> <name> <bounds.json> Run a reviewed plan (provider charges); --armetiq-login for sandboxed Windows
  --screen on plan/trial dev                   Adaptive sandboxed screening, separate screen ledger
  --finalist on trial dev                      Serial confirmation of screened baseline then winner
  receipts <journal.jsonl>                     Reconcile host reservations and receipts offline
  record dev|holdout <dir> <name> <run.jsonl>  Score a saved report offline
Use --pack with --list or plan: ${packs.join(", ")} (default: all end-to-end cases),
  tools (all targeted cases), tool:<name> (one tool, e.g. tool:read),
  tool:code_graph:<mode> (architecture, dependencies, imports, impact, languages, changes, trace, contracts or evidence).
See tools/autoresearch/program.md for the experiment protocol.`;

async function stdinAccess() {
  if (process.stdin.isTTY) throw new Error("Pipe a short-lived benchmark-only Codex token to stdin. Do not put credentials in the plan.");
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 16384) throw new Error("Invalid host authorization.");
    chunks.push(chunk);
  }
  const apiKey = Buffer.concat(chunks).toString("utf8").trim();
  if (!apiKey || /\s/.test(apiKey)) throw new Error("Missing or invalid host authorization.");
  return apiKey;
}

async function sandboxBroker(model, limit, login, journalPath) {
  const budget = createTrialBudget(model, limit);
  const token = login ? undefined : await stdinAccess();
  const journal = createJournal(journalPath);
  return async (maxCostUsd, slot) => createCodexInferenceBridge({ sdkRoot: installation(), apiKey: token ?? await loginAccess(), budget, maxCostUsd, journal, slot });
}

async function runTrial(split, input, report, checkIdentity, { execution, login, screening, incumbent }) {
  const bounds = JSON.parse(readFileSync(input, "utf8"));
  const batch = await plan(split, bounds.extensionsDir, bounds.model, bounds.pack, execution);
  const width = screening ? "adaptive" : 1;
  if (width !== 1) batch.parallelism = width;
  const sandboxed = execution === "sandboxed";
  const limit = sandboxed ? bounds.batchLimitUsd : 10;
  if (sandboxed) delete bounds.batchLimitUsd;
  let reserved = 0;
  const jobs = bounds.jobs.map(({ upperBoundUsd, justification, ...job }) => {
    const micros = Math.round(upperBoundUsd * 1e6);
    if (!Number.isSafeInteger(micros) || micros <= 0 || micros / 1e6 !== upperBoundUsd
      || typeof justification !== "string" || !justification.trim()) throw new Error("Each job needs a positive upperBoundUsd (six decimals max) and justification.");
    reserved += micros;
    return job;
  });
  if (!isDeepStrictEqual({ ...bounds, jobs }, batch) || reserved > 10_000_000 || reserved > limit * 1e6) throw new Error("Expected the exact plan with at most $10 in reservations.");
  if (jobs.some(job => job.target === "computer_use") && !existsSync(join(batch.extensionsDir, "computer-use.js"))) {
    throw new Error("This pack requires a snapshot with the computer_use extension. No prompts sent.");
  }
  const install = process.env.ARMETIQ_PI_INSTALL;
  const executable = install && resolve(install, process.platform === "win32" ? "pi.exe" : "pi");
  if (!sandboxed && (!executable || !existsSync(executable) || !process.env.ARMETIQ_VAULT_EXE)) throw new Error("Set ARMETIQ_PI_INSTALL and ARMETIQ_VAULT_EXE before a connected trial.");
  const { model, datasetVersion, extensionHash, datasetAndGraderHash, graphHelperHash } = batch;
  if (sandboxed && !batch.runtime) throw new Error("Provision ARMETIQ_PI_NODE and regenerate the sandboxed plan before running.");
  if (sandboxed && graphHelperHash === null) throw new Error("The staged native helper is required for this pack.");
  const interpreters = await researchVersions(jobs, sandboxed);
  checkIdentity({ ...batch, interpreters });
  const journalPath = `${report}.receipts.jsonl`;
  const broker = sandboxed ? await sandboxBroker(model, limit, login, journalPath) : undefined;
  let reportedUsd = 0;
  const pythonIds = jobs.filter(job => job.suite === "polyglot").map(job => job.case);
  const exercises = pythonIds.length ? await loadExercises(pythonIds) : undefined;
  const configuration = { execution, ...(sandboxed && { runtime: batch.runtime }), extensionHash, datasetAndGraderHash, interpreters, pack: batch.pack,
    ...(graphHelperHash && { graphHelperHash }), node: process.version, platform: process.platform, arch: process.arch };
  writeFileSync(report, "", { flag: "wx" });
  const emit = row => appendFileSync(report, `${JSON.stringify({ model, datasetVersion, ...row })}\n`);
  const guard = regressionGuard(incumbent);
  let completed = 0;
  async function run(index, wait) {
    const job = jobs[index];
    process.stderr.write(`${index + 1}/${jobs.length}: ${job.case} round ${job.round}\n`);
    let bridge;
    async function acquire() {
      if (wait) await wait();
      bridge = await broker(bounds.jobs[index].upperBoundUsd, index);
      return bridge;
    }
    let row;
    try {
      const inference = wait ? acquire : sandboxed ? await acquire() : undefined;
      row = await attempt(job, batch, executable, exercises, inference);
    } catch (error) {
      if (bridge) emit({ type: "interruption", split, ...job, spend: bridge.stats() });
      throw error;
    }
    reportedUsd += row.costUsd;
    emit({ type: "run", split, ...row, ...(width !== 1 && { parallelism: width }) });
    if (row.costUsd > bounds.jobs[index].upperBoundUsd) throw new Error("Cost exceeded the reservation; stopping before the next job.");
    completed++;
    return guard(row);
  }
  const start = performance.now();
  let rejection, peak;
  if (screening) {
    ({ rejection, peak } = await screen(jobs.length, run));
  } else {
    for (let index = 0; index < jobs.length && !rejection; index++) rejection = await run(index);
  }
  if (sandboxed) {
    const receipts = reconcileJournal(journalPath);
    if (!receipts.requests || receipts.heldUsd || Math.abs(receipts.costUsd - reportedUsd) > 1e-10) throw new Error("Unreconciled inference journal.");
  }
  const current = await plan(split, batch.extensionsDir, model, batch.pack, execution);
  if (width !== 1) current.parallelism = width;
  if (!isDeepStrictEqual(batch, current)) throw new Error("Benchmark files changed during the run.");
  const wallMs = performance.now() - start;
  if (rejection && completed < jobs.length) {
    const partial = { type: "early-rejection", completed, planned: jobs.length, rejection, reportedUsd, wallMs, peak, configuration };
    emit(partial);
    return partial;
  }
  emit({ type: "summary", parallelism: width, rounds, configuration, wallMs, peak });
}

async function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    screen: { type: "boolean" }, finalist: { type: "boolean" }, "armetiq-login": { type: "boolean" }, execution: { type: "string" }, list: { type: "boolean" }, coverage: { type: "boolean" }, help: { type: "boolean" }, pack: { type: "string" },
  } });
  const [command, split, ...args] = positionals;
  if (command === "receipts" && positionals.length === 2 && !Object.keys(values).length) return print(reconcileJournal(split));
  const screening = values.screen;
  if (screening && values.finalist) throw new Error("Choose one scheduling mode.");
  if (command === "sandboxed") {
    if (positionals.length !== 1 || Object.keys(values).some(key => key !== "screen")) throw new Error(help);
    const { runSandboxed, compareScreen } = await import("./sandboxed.mjs");
    return print(screening ? await compareScreen() : await runSandboxed());
  }
  if (values.coverage) return print(coverage());
  if (values.list) return print(inventory(values.pack));
  if (!command || values.help) return process.stdout.write(`${help}\n`);
  if (!["dev", "holdout"].includes(split) || !["plan", "trial", "record"].includes(command)) throw new Error(help);
  const execution = values.execution ?? (process.platform === "win32" ? "sandboxed" : "external");
  const login = values["armetiq-login"];
  if (login && (command !== "trial" || execution !== "sandboxed")) throw new Error("--armetiq-login requires a sandboxed trial.");
  if (values.finalist && command !== "trial") throw new Error("Use a serial plan for finalist validation.");
  if ((screening || values.finalist) && (split !== "dev" || execution !== "sandboxed" || command === "record")) {
    throw new Error("Screening and finalist runs require a sandboxed development plan or trial.");
  }
  if (command === "plan" && args.length <= 2) {
    const batch = await plan(split, args[0], args[1], values.pack, execution);
    if (screening) batch.parallelism = "adaptive";
    return print(batch);
  }
  if (values.pack) throw new Error("Choose the pack at planning time. Use one ledger directory per pack.");
  const [dir, label, input] = args;
  if (command === "plan" || !input || !/^[a-zA-Z0-9_-]+$/.test(label) || args.length !== 3) throw new Error(help);
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, "trial.lock");
  writeFileSync(lock, String(process.pid), { flag: "wx" });
  try {
    await evaluate({ command, split, dir, label, input, screening, execution, login, confirm: values.finalist });
  } finally {
    unlinkSync(lock);
  }
}

async function evaluate({ command, split, dir, label, input, screening, execution, login, confirm }) {
  const stage = screening ? "screen" : split;
  const ledger = join(dir, `${stage}.jsonl`);
  const history = existsSync(ledger) ? readLines(ledger) : [];
  if (screening && existsSync(join(dir, "dev.jsonl"))) throw new Error("Screening is frozen after serial validation starts.");
  if (history.some(entry => entry.label === label)) throw new Error("Choose a new experiment name.");
  if (split === "holdout" && history.length >= 2) throw new Error("Holdout already evaluated; do not tune on it.");
  const best = history.findLast(entry => entry.decision === "baseline" || entry.decision === "keep");
  let expected;
  if (split === "dev" && !screening && !confirm && existsSync(join(dir, "screen.jsonl"))) {
    throw new Error("Use --finalist to confirm a screened candidate.");
  }
  if (confirm) expected = finalist(readLines(join(dir, "screen.jsonl")), history);
  if (split === "holdout") {
    const dev = readLines(join(dir, "dev.jsonl"));
    const winner = dev.findLast(entry => entry.decision === "keep");
    if (!winner) throw new Error("First retain a development candidate.");
    expected = best ? winner : dev[0];
  }
  function checkIdentity(run) {
    const reference = expected ?? best;
    if (screening && history.some(entry => entry.extensionHash === run.extensionHash)) throw new Error("Already screened this snapshot.");
    if (reference && (run.model !== reference.condition.model || run.datasetVersion !== reference.condition.datasetVersion
      || run.datasetAndGraderHash !== reference.condition.environment.datasetAndGraderHash
      || run.pack !== reference.condition.environment.pack
      || (screening || confirm) && (reference.condition.environment.node !== process.version ||
        reference.condition.environment.platform !== process.platform || reference.condition.environment.arch !== process.arch)
      || run.execution !== reference.condition.environment.execution
      || !isDeepStrictEqual(run.runtime, reference.condition.environment.runtime)
      || run.graphHelperHash !== reference.condition.environment.graphHelperHash
      || !isDeepStrictEqual(run.interpreters, reference.condition.environment.interpreters)
      || (expected && run.extensionHash !== expected.extensionHash))) throw new Error("Run does not match the expected benchmark or holdout snapshot.");
  }
  const report = command === "record" ? input : join(dir, `${stage}-${label}.jsonl`);
  if (command === "trial") {
    const partial = await runTrial(split, input, report, checkIdentity, {
      execution, login, screening, incumbent: screening || confirm ? best : undefined,
    });
    if (partial) return print({ ...partial, decision: "discard", report, against: best.label });
  }
  const records = readLines(report);
  if (records.some(row => row.type === "interruption")) throw new Error("An interrupted batch cannot be scored.");
  const trial = screening ? measureScreen(records) : measure(split, records);
  const { environment } = trial.condition;
  if (Number(trial.condition.datasetVersion) >= 6 && (!["sandboxed", "external"].includes(environment.execution)
      || (environment.execution === "sandboxed" && !environment.runtime)
      || records.some(row => row.type === "run" && row.execution !== environment.execution))) {
    throw new Error("Missing or inconsistent execution identity.");
  }
  checkIdentity({ ...trial.condition, ...trial.condition.environment, extensionHash: trial.extensionHash });
  const verdict = best ? decide(best, trial) : { decision: "baseline" };
  const entry = { label, report, against: best?.label, ...trial, ...verdict };
  if (split === "dev") {
    const rejected = new Set(history.slice(history.lastIndexOf(best) + 1).map(row => row.extensionHash));
    rejected.add(entry.extensionHash);
    rejected.delete(best?.extensionHash);
    entry.plateau = entry.decision === "discard" && rejected.size >= (screening || environment.pack?.includes(":action:") ? 5 : 2);
  }
  appendFileSync(ledger, `${JSON.stringify(entry)}\n`);
  print(entry);
}

main(process.argv.slice(2)).catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
