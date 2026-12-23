import { isDeepStrictEqual } from "node:util";
import { createAdmission } from "./admission.mjs";
import { rounds } from "./catalog.mjs";

// Never infer a loss from latency or token counts while quality can still improve.
export function regressionGuard(best) {
  const losses = new Map();
  return row => {
    if (!best) return;
    const prior = best.cases[row.case];
    const counts = losses.get(row.case) ?? { correct: 0, passed: 0 };
    losses.set(row.case, counts);
    for (const key of ["correct", "passed"]) {
      if (typeof row[key] !== "boolean" || !Number.isInteger(prior?.[key]) || prior[key] < 0 || prior[key] > rounds) {
        throw new Error("Invalid case evidence for early rejection.");
      }
      if (!row[key]) counts[key]++;
      if (rounds - counts[key] < prior[key]) return { case: row.case, metric: key, maximum: rounds - counts[key], incumbent: prior[key] };
    }
  };
}

export function finalist(screens, serial) {
  const winner = screens.findLast(row => row.decision === "keep");
  if (!winner || screens[0]?.decision !== "baseline") throw new Error("Screen a baseline and retain a candidate first.");
  if (!isDeepStrictEqual(screens[0].condition, winner.condition)) throw new Error("Screening conditions changed.");
  if (!serial.length) return screens[0];
  if (serial.length !== 1 || serial[0].decision !== "baseline" || serial[0].extensionHash !== screens[0].extensionHash) {
    throw new Error("Expected only the original serial baseline before the finalist.");
  }
  if (winner.condition && !isDeepStrictEqual({ ...serial[0].condition, screening: true }, winner.condition)) {
    throw new Error("Serial baseline and screening conditions differ.");
  }
  return winner;
}

// A single lookahead worker may prepare an isolated checkout and Pi process. It
// waits at beforePrompt with no inference bridge. Permits last through cleanup.
export async function screen(count, run, admission = createAdmission(), interval = 1000) {
  const pending = new Set();
  const waiting = [];
  const cancelled = new Error("Screen stopped before inference.");
  let wake = Promise.withResolvers();
  let next = 0;
  let active = 0;
  let peak = 0;
  let rejection;
  let failure;
  function start(index) {
    let admitted = false;
    const task = Promise.resolve().then(() => run(index, () => {
      if (failure || rejection) throw cancelled;
      const permit = Promise.withResolvers();
      waiting.push({ permit, admit() { admitted = true; active++; } });
      wake.resolve();
      return permit.promise;
    })).then(reason => {
      if (reason) rejection ??= reason;
      admission.completed();
    }).catch(error => {
      if (error !== cancelled) {
        failure ??= error;
        admission.slow();
      }
    }).finally(() => {
      if (admitted) active--;
      pending.delete(task);
      wake.resolve();
    });
    pending.add(task);
  }
  try {
    while (!failure && !rejection && (next < count || pending.size)) {
      const { limit, freeGiB } = admission.sample(pending.size);
      while (active < limit && waiting.length) {
        const worker = waiting.shift();
        worker.admit();
        worker.permit.resolve(true);
        peak = Math.max(peak, active);
      }
      const lookahead = limit > 0 && freeGiB >= 6 ? 1 : 0;
      if (next < count && pending.size < limit + lookahead) start(next++);
      const timer = setTimeout(wake.resolve, interval);
      await wake.promise;
      clearTimeout(timer);
      wake = Promise.withResolvers();
    }
  } catch (error) {
    failure = error;
  } finally {
    for (const { permit } of waiting) permit.reject(cancelled);
    await Promise.allSettled(pending);
  }
  if (failure) throw failure;
  return { peak, rejection };
}
