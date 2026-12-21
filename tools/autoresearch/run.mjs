import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { inventory, packs, rounds } from "./catalog.mjs";
import { loadExercises } from "./polyglot.mjs";
import { researchVersions } from "./research.mjs";
import { attempt, plan } from "./harness.mjs";
import { decide, measure } from "./score.mjs";
import { installation } from "./sandbox-runtime.mjs";
import { codexRequestCeilingUsd, createCodexInferenceBridge, createInferenceBudget, inferenceModel } from "./inference.mjs";
import { coverage } from "./tools/index.mjs";

const print = value => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
const readLines = path => readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
const help = `npm run --silent bench:tools -- <command>
  --list                                       Show public cases offline
  --coverage                                   Count positive, holdout and avoidance cases per tool
  sandboxed [--prewarm]                        Offline Windows controls or paired startup comparison
  plan dev|holdout [extensions-dir] [model]     Print an offline plan; --execution sandboxed for Windows
  trial dev|holdout <dir> <name> <bounds.json> Run a reviewed plan (provider charges)
  record dev|holdout <dir> <name> <run.jsonl>  Score a saved report offline
Use --pack with --list or plan: ${packs.join(", ")} (default: all end-to-end cases),
  tools (all targeted cases), tool:<name> (one tool, e.g. tool:read),
  tool:code_graph:architecture (native) or tool:code_graph:contracts (local).
See tools/autoresearch/program.md for the experiment protocol.`;

async function sandboxBroker(model, limit) {
  if (model !== inferenceModel || typeof limit !== "number" || !Number.isSafeInteger(limit * 1e6) || limit < codexRequestCeilingUsd || limit > 10) {
    throw new Error(`Sandboxed trials require ${inferenceModel} and a reviewed batchLimitUsd between ${codexRequestCeilingUsd} and 10.`);
  }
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
  const budget = createInferenceBudget({ maxCostUsd: limit });
  return maxCostUsd => createCodexInferenceBridge({ sdkRoot: installation(), apiKey, budget, maxCostUsd });
}

async function runTrial(split, input, report, checkIdentity, execution) {
  const bounds = JSON.parse(readFileSync(input, "utf8"));
  const batch = await plan(split, bounds.extensionsDir, bounds.model, bounds.pack, execution);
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
  const broker = sandboxed ? await sandboxBroker(model, limit) : undefined;
  const pythonIds = jobs.filter(job => job.suite === "polyglot").map(job => job.case);
  const exercises = pythonIds.length ? await loadExercises(pythonIds) : undefined;
  const configuration = { execution, ...(sandboxed && { runtime: batch.runtime }), extensionHash, datasetAndGraderHash, interpreters, pack: batch.pack,
    ...(graphHelperHash && { graphHelperHash }), node: process.version, platform: process.platform, arch: process.arch };
  writeFileSync(report, "", { flag: "wx" });
  const emit = row => appendFileSync(report, `${JSON.stringify({ model, datasetVersion, ...row })}\n`);
  for (const [index, job] of jobs.entries()) {
    process.stderr.write(`${index + 1}/${jobs.length}: ${job.case} round ${job.round}\n`);
    const bridge = await broker?.(bounds.jobs[index].upperBoundUsd);
    let row;
    try {
      row = await attempt(job, batch, executable, exercises, bridge);
    } catch (error) {
      if (bridge) emit({ type: "interruption", split, ...job, spend: bridge.stats() });
      throw error;
    }
    emit({ type: "run", split, ...row });
    if (row.costUsd > bounds.jobs[index].upperBoundUsd) throw new Error("Cost exceeded the reservation; stopping before the next job.");
  }
  if (!isDeepStrictEqual(batch, await plan(split, batch.extensionsDir, model, batch.pack, execution))) throw new Error("Benchmark files changed during the run.");
  emit({ type: "summary", parallelism: 1, rounds, configuration });
}

async function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    prewarm: { type: "boolean" }, execution: { type: "string" }, list: { type: "boolean" }, coverage: { type: "boolean" }, help: { type: "boolean" }, pack: { type: "string" },
  } });
  const [command, split, ...args] = positionals;
  if (values.prewarm && command !== "sandboxed") throw new Error("Prewarming is an offline sandboxed comparison only.");
  if (command === "sandboxed") {
    if (positionals.length !== 1 || Object.keys(values).some(key => key !== "prewarm")) throw new Error(help);
    const { runSandboxed, compareStartup } = await import("./sandboxed.mjs");
    return print(values.prewarm ? await compareStartup() : await runSandboxed());
  }
  if (values.coverage) return print(coverage());
  if (values.list) return print(inventory(values.pack));
  if (!command || values.help) return process.stdout.write(`${help}\n`);
  if (!["dev", "holdout"].includes(split) || !["plan", "trial", "record"].includes(command)) throw new Error(help);
  const execution = values.execution ?? (process.platform === "win32" ? "sandboxed" : "external");
  if (command === "plan" && args.length <= 2) return print(await plan(split, args[0], args[1], values.pack, execution));
  if (values.pack) throw new Error("Choose the pack at planning time. Use one ledger directory per pack.");
  const [dir, label, input] = args;
  if (command === "plan" || !input || !/^[a-zA-Z0-9_-]+$/.test(label) || args.length !== 3) throw new Error(help);
  mkdirSync(dir, { recursive: true });
  const ledger = join(dir, `${split}.jsonl`);
  const history = existsSync(ledger) ? readLines(ledger) : [];
  if (history.some(entry => entry.label === label)) throw new Error("Choose a new experiment name.");
  if (split === "holdout" && history.length >= 2) throw new Error("Holdout already evaluated; do not tune on it.");
  const best = history.findLast(entry => entry.decision === "baseline" || entry.decision === "keep");
  let expected;
  if (split === "holdout") {
    const dev = readLines(join(dir, "dev.jsonl"));
    const winner = dev.findLast(entry => entry.decision === "keep");
    if (!winner) throw new Error("First retain a development candidate.");
    expected = best ? winner : dev[0];
  }
  function checkIdentity(run) {
    const reference = expected ?? best;
    if (reference && (run.model !== reference.condition.model || run.datasetVersion !== reference.condition.datasetVersion
      || run.datasetAndGraderHash !== reference.condition.environment.datasetAndGraderHash
      || run.pack !== reference.condition.environment.pack
      || run.execution !== reference.condition.environment.execution
      || !isDeepStrictEqual(run.runtime, reference.condition.environment.runtime)
      || run.graphHelperHash !== reference.condition.environment.graphHelperHash
      || !isDeepStrictEqual(run.interpreters, reference.condition.environment.interpreters)
      || (expected && run.extensionHash !== expected.extensionHash))) throw new Error("Run does not match the expected benchmark or holdout snapshot.");
  }
  const report = command === "record" ? input : join(dir, `${split}-${label}.jsonl`);
  if (command === "trial") await runTrial(split, input, report, checkIdentity, execution);
  const records = readLines(report);
  if (records.some(row => row.type === "interruption")) throw new Error("An interrupted batch cannot be scored.");
  const trial = measure(split, records);
  const { environment } = trial.condition;
  if (Number(trial.condition.datasetVersion) >= 6 && (!["sandboxed", "external"].includes(environment.execution)
      || (environment.execution === "sandboxed" && !environment.runtime)
      || records.some(row => row.type === "run" && row.execution !== environment.execution))) {
    throw new Error("Missing or inconsistent execution identity.");
  }
  checkIdentity({ ...trial.condition, ...trial.condition.environment, extensionHash: trial.extensionHash });
  const verdict = best ? decide(best, trial) : { decision: "baseline" };
  const entry = { label, report, against: best?.label, ...trial, ...verdict };
  appendFileSync(ledger, `${JSON.stringify(entry)}\n`);
  print(entry);
}

main(process.argv.slice(2)).catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
