import { cpus, freemem } from "node:os";
import { performance } from "node:perf_hooks";

const GIB = 1024 ** 3;
const CPU_TARGET = 0.8;
const CPU_RAMP = 0.75;
const CPU_PAUSE = 0.95;
const CPU_WINDOW = 3;
const SAMPLE_MS = 1_000;
const RAMP_MS = 3_000;
const BACKOFF_MS = 6_000;

function cpuTotals(cpu) {
  let total = 0;
  let idle = 0;
  for (const { times } of cpu()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { total, idle };
}

function cpuMeter(cpu) {
  const idleFractions = [];
  let lastCpu;
  let cpuAt = -Infinity;
  return (at) => {
    if (at - cpuAt < SAMPLE_MS) return;
    const next = cpuTotals(cpu);
    const total = next.total - (lastCpu?.total ?? next.total);
    const idle = next.idle - (lastCpu?.idle ?? next.idle);
    lastCpu = next;
    cpuAt = at;
    if (total <= 0 || idle < 0 || idle > total) return;
    idleFractions.push(idle / total);
    if (idleFractions.length > CPU_WINDOW) idleFractions.shift();
    const load = 1 - idleFractions.reduce((sum, fraction) => sum + fraction, 0) / idleFractions.length;
    const rawLoad = 1 - idle / total;
    const priorLoad = 1 - (idleFractions.at(-2) ?? 1);
    return {
      load,
      spike: rawLoad >= CPU_PAUSE,
      sustained: load > CPU_TARGET && rawLoad > CPU_TARGET && priorLoad > CPU_TARGET,
    };
  };
}

// The caller owns wakeups and worker lifetimes. Limits only govern new admissions.
export function createAdmission({ cpu = cpus, freeMemory = freemem, now = () => performance.now() } = {}) {
  const measureCpu = cpuMeter(cpu);
  let pressure = { load: 0, spike: false, sustained: false };
  let limit = 1;
  let windowAt = now();
  let finishes = 0;
  let previousRate = 0;
  let backoffUntil = -Infinity;

  function resetWindow(at, rate = 0) {
    windowAt = at;
    finishes = 0;
    previousRate = rate;
  }

  function backoff(at) {
    limit = Math.max(0, limit - 1);
    backoffUntil = at + BACKOFF_MS;
    resetWindow(at);
  }

  function considerRamp(active, at) {
    if (active < limit) {
      resetWindow(at);
      return;
    }
    const elapsed = at - windowAt;
    if (elapsed < RAMP_MS || at < backoffUntil) return;
    const rate = finishes / elapsed;
    // Compare saturated windows only. A sparse baseline is too noisy to use.
    if (rate < previousRate * 0.8) {
      backoff(at);
      return;
    }
    if (pressure.load < CPU_RAMP) {
      limit++;
      resetWindow(at, finishes >= 3 ? rate : 0);
    } else {
      resetWindow(at);
    }
  }

  return {
    sample(active) {
      const at = now();
      const freeGiB = freeMemory() / GIB;
      const measured = measureCpu(at);
      if (measured) pressure = measured;
      const { load, spike } = pressure;
      if (freeGiB < 4) {
        limit = 0;
        resetWindow(at);
      } else if (measured?.sustained) {
        limit = Math.max(0, Math.min(active, limit) - 1);
        resetWindow(at);
      } else if (!spike) {
        if (limit === 0 && at >= backoffUntil && load <= CPU_TARGET) {
          limit = 1;
          resetWindow(at);
        } else if (limit > 0 && measured) {
          considerRamp(active, at);
        }
      }
      // A raw spike closes admission without changing the underlying limit.
      // Windows interrupted by a pause aren't comparable for throughput backoff.
      if (spike) previousRate = 0;
      return { limit: spike ? 0 : limit, load, freeGiB };
    },
    completed() {
      finishes++;
    },
    slow() {
      backoff(now());
    },
  };
}
