import { isDeepStrictEqual } from "node:util";
import { matchesUsageTotals, usageTotals } from "./usage.mjs";
import { jobsFor, rounds } from "./catalog.mjs";
import { needsGraphHelper } from "./tools/index.mjs";
import { addToolUsage, adopted, toolGrade } from "./tool-metrics.mjs";

export function measure(split, records) {
  return validatedBatch(split, records, 1);
}

export function measureScreen(records) {
  const result = validatedBatch("dev", records, "adaptive");
  const { environment } = result.condition;
  if (environment.execution !== "sandboxed" || !environment.runtime) throw new Error("Missing sandbox identity.");
  const { wallMs, peak } = records.find(row => row.type === "summary");
  result.condition.screening = true;
  return { ...result, wallMs, peak };
}

function validatedBatch(split, records, width) {
  const summaries = records.filter(r => r.type === "summary");
  const summary = summaries[0];
  if (records.some(row => row.type !== "summary" && row.type !== "run")) throw new Error("Cannot score a partial or interrupted batch.");
  if (summaries.length !== 1 || summary.parallelism !== width || summary.rounds !== rounds || summary.spend?.stopped) {
    throw new Error("Expected one finished serial benchmark batch, three rounds without a spend stop.");
  }
  const { model, datasetVersion, configuration } = summary;
  const { extensionHash, ...environment } = configuration;
  if (!model || !datasetVersion || !extensionHash || !environment.datasetAndGraderHash) throw new Error("Missing benchmark identity.");
  const cases = {};
  const pending = new Set();
  const toolTotals = new Map();
  for (const { suite, case: id, variant, round, target, phase, mode, expectedActions, maxTargetCalls } of jobsFor(split, environment.pack)) {
    if (needsGraphHelper(mode) && !environment.graphHelperHash) throw new Error("Missing native graph helper identity.");
    cases[id] ??= { suite, correct: 0, passed: 0, answerMs: 0, tokens: 0, cacheRead: 0,
      ...(target && { target, phase, mode, expectedActions, maxTargetCalls, available: 0, targetedCalls: 0, targetErrors: 0, adopted: 0, avoided: 0 }) };
    pending.add(`${suite}/${id}/${variant}/${round}`);
  }
  for (const row of records.filter(r => r.type === "run")) {
    const key = `${row.suite}/${row.case}/${row.variant}/${row.round}`;
    if ((row.parallelism ?? 1) !== width || (width !== 1 && row.execution !== "sandboxed")) throw new Error("Inconsistent parallelism.");
    if (!pending.delete(key) || row.split !== split || row.model !== model || row.datasetVersion !== datasetVersion) {
      throw new Error(`Unexpected or duplicate attempt: ${key}`);
    }
    const totals = usageTotals(row);
    if (row.error || !row.promptStarted || !Number.isFinite(row.promptMs) || row.promptMs <= 0
      || typeof row.correct !== "boolean" || typeof row.passed !== "boolean" || (row.passed && !row.correct)
      || !row.parentUsageComplete || row.stackUsageComplete === false || row.titleUsageComplete === false
      || !totals || !matchesUsageTotals(row, totals)) throw new Error(`Invalid or incomplete measurement: ${key}`);
    const c = cases[row.case];
    if (Number(datasetVersion) >= 4 || c.target || row.toolUsage) addToolUsage(toolTotals, row.toolUsage);
    if (c.target) {
      if (row.target !== c.target || row.phase !== c.phase || row.mode !== c.mode || !isDeepStrictEqual(row.expectedActions, c.expectedActions) || row.maxTargetCalls !== c.maxTargetCalls || toolGrade(c, row) !== row.passed) {
        throw new Error(`Inconsistent tool grade: ${key}`);
      }
      const stats = row.toolUsage[c.target];
      c.available += Number(row.targetRegistered);
      c.targetedCalls += stats?.calls ?? 0;
      c.targetErrors += stats?.errors ?? 0;
      if (c.phase === "discrimination") c.avoided += Number(row.targetRegistered && !stats);
      else c.adopted += Number(adopted(c, row));
    }
    c.correct += Number(row.correct);
    c.passed += Number(row.passed);
    c.answerMs += row.promptMs;
    c.tokens += totals.agentTokens;
    c.cacheRead += totals.cacheRead;
  }
  if (pending.size) throw new Error(`Missing attempts: ${[...pending].join(", ")}`);
  const rows = Object.values(cases);
  const suites = Object.entries(Object.groupBy(rows, row => row.suite));
  const targets = Object.entries(Object.groupBy(rows.filter(row => row.target), row => row.target));
  const actions = Object.groupBy(rows.filter(row => row.expectedActions), row => `${row.target}:${row.expectedActions.join("|")}`);
  return {
    condition: { split, model, datasetVersion, environment }, extensionHash, cases,
    bySuite: Object.fromEntries(suites.map(([name, group]) => [name, summarize(group)])),
    toolUsage: Object.fromEntries(toolTotals),
    byAction: Object.fromEntries(Object.entries(actions).map(([name, group]) => [name, summarizeTarget(group)])),
    byTarget: Object.fromEntries(targets.map(([name, group]) => [name, summarizeTarget(group)])),
    ...summarize(rows),
  };
}

function summarizeTarget(rows) {
  const sum = field => rows.reduce((total, row) => total + row[field], 0);
  const positive = rows.filter(row => row.phase !== "discrimination").length;
  return {
    ...summarize(rows), available: sum("available"), calls: sum("targetedCalls"), errors: sum("targetErrors"),
    useAttempts: positive * rounds, adopted: sum("adopted"),
    avoidanceAttempts: (rows.length - positive) * rounds, avoided: sum("avoided"),
  };
}

function summarize(rows) {
  const sum = field => rows.reduce((total, c) => total + c[field], 0);
  const attempts = rows.length * rounds;
  const tokens = sum("tokens");
  const cacheRead = sum("cacheRead");
  return {
    caseCount: rows.length, accuracy: sum("correct") / attempts, passed: sum("passed"), attempts,
    meanAnswerMs: sum("answerMs") / attempts, tokens, cacheRead, cacheReadShare: cacheRead / tokens,
    nonReadTokens: tokens - cacheRead,
  };
}

export function decide(best, trial) {
  if (!isDeepStrictEqual(best.condition, trial.condition)) throw new Error("Benchmark conditions changed; start a new baseline.");
  for (const [id, c] of Object.entries(best.cases)) {
    if (trial.cases[id].correct < c.correct || trial.cases[id].passed < c.passed) {
      return { decision: "discard", reason: `Correctness or pass regression: ${id}` };
    }
  }
  if (trial.accuracy > best.accuracy || trial.passed > best.passed) {
    return { decision: "keep", reason: "More correct or verified answers" };
  }
  if (!trial.passed) return { decision: "discard", reason: "No verified answers" };
  // Savings are not interchangeable: extra cached padding must never win.
  if (trial.condition.screening) {
    const saved = trial.tokens < best.tokens || trial.nonReadTokens < best.nonReadTokens;
    return saved && trial.tokens <= best.tokens && trial.nonReadTokens <= best.nonReadTokens
      ? { decision: "keep", reason: "Lower screening token use" }
      : { decision: "discard", reason: "No screening improvement" };
  }
  const time = trial.meanAnswerMs / best.meanAnswerMs;
  if (trial.tokens > best.tokens || trial.nonReadTokens > best.nonReadTokens || time > 1.05) {
    return { decision: "discard", reason: "Token or latency regression" };
  }
  if (time <= 0.95 || trial.tokens < best.tokens || trial.nonReadTokens < best.nonReadTokens) {
    return { decision: "keep", reason: "Lower latency, total tokens or non-cache-read tokens" };
  }
  return { decision: "discard", reason: "No measurable improvement" };
}
