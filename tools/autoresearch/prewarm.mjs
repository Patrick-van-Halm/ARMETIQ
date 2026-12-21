// Startup may overlap only startup. Every worker must reach the barrier before
// any prompt, and the next permit follows grading, reporting and budget checks.
export async function runPairs(jobs, run) {
  for (let first = 0; first < jobs.length; first += 2) {
    const group = jobs.slice(first, first + 2).map((job, offset) => {
      const ready = Promise.withResolvers();
      const permit = Promise.withResolvers();
      const done = run(job, first + offset, () => {
        ready.resolve();
        return permit.promise;
      });
      done.catch(ready.reject);
      return { ready: ready.promise, permit, done };
    });
    try {
      await Promise.all(group.map(worker => worker.ready));
      for (const worker of group) {
        worker.permit.resolve(true);
        await worker.done;
      }
    } finally {
      for (const worker of group) worker.permit.resolve(false);
      await Promise.allSettled(group.map(worker => worker.done));
    }
  }
}
