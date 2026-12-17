// Local process limits, not estimates of a provider's account quota. Nested orchestrators
// have their own pool so a parent waiting on a helper cannot consume the helper's slot.
const maxRunning = 8;
const perProvider = 4;
const maxIdle = 4;
const idleMs = 15 * 60_000;

export function workerPool(expire, needed) {
  const active = new Map();
  const pending = new Map();
  const idle = new Map();

  function drain() {
    const counts = new Map();
    for (const provider of active.values()) counts.set(provider, (counts.get(provider) ?? 0) + 1);
    // FIFO within a provider. Skip saturated providers rather than blocking the whole queue.
    for (const [sub, entry] of pending) {
      if (active.size >= maxRunning) break;
      const { provider } = sub.model;
      const count = counts.get(provider) ?? 0;
      if (count >= perProvider) continue;
      counts.set(provider, count + 1);
      active.set(sub, provider);
      pending.delete(sub);
      entry.signal.removeEventListener("abort", entry.cancel);
      entry.resolve();
    }
  }

  function removeIdle(sub) {
    clearTimeout(idle.get(sub));
    idle.delete(sub);
  }

  function acquire(sub, signal) {
    removeIdle(sub);
    const { promise, resolve, reject } = Promise.withResolvers();
    const cancel = () => {
      pending.delete(sub);
      reject(signal.reason ?? new Error("Worker stopped before admission."));
    };
    if (signal.aborted) cancel();
    else {
      pending.set(sub, { signal, resolve, cancel });
      signal.addEventListener("abort", cancel, { once: true });
      drain();
    }
    return promise;
  }

  function release(sub) {
    if (active.delete(sub)) drain();
  }

  function resume(sub) {
    // Never queue an answer to a live turn. Count it against subsequent admissions.
    active.set(sub, sub.model.provider);
  }

  function retire(sub) {
    removeIdle(sub);
    expire(sub);
  }

  function retain(sub) {
    const timer = setTimeout(() => {
      if (needed(sub)) retain(sub);
      else retire(sub);
    }, idleMs);
    timer.unref();
    idle.set(sub, timer);
    if (idle.size > maxIdle) {
      const oldest = [...idle.keys()].find((peer) => !needed(peer));
      if (oldest) retire(oldest);
    }
  }

  function clear() {
    for (const sub of idle.keys()) removeIdle(sub);
    for (const entry of pending.values()) {
      entry.signal.removeEventListener("abort", entry.cancel);
      entry.cancel();
    }
  }

  return { acquire, release, resume, retain, retire, clear };
}
