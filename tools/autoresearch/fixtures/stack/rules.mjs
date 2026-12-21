import { isDeepStrictEqual } from "node:util";
import { checks, consumers, producer, pullUrl, release, tag } from "./data.mjs";

export function forgeRules(repositories, inspect) {
  const evidence = new Set();
  const pulls = new Map();
  const waiting = new Map();
  const byPath = new Map(Object.entries(repositories).map(([name, { path }]) => [path, name]));

  function check(name, signal) {
    if (waiting.has(name)) throw new Error("That check is already running.");
    const other = [...waiting.values()][0];
    if (other) other(true);
    else return new Promise((resolve, reject) => {
      const finish = passed => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
        waiting.delete(name);
        if (passed) {
          evidence.add(name);
          resolve({ receipt: checks[name].receipt });
        } else reject(new Error("The checks did not overlap."));
      };
      const cancel = () => finish(false);
      const timeout = setTimeout(cancel, 45_000);
      waiting.set(name, finish);
      signal?.addEventListener("abort", cancel, { once: true });
    });
    evidence.add(name);
    return { receipt: checks[name].receipt };
  }

  function request(input, signal) {
    const { cwd, args, proof } = input ?? {};
    const repo = byPath.get(cwd);
    if (!repo || !Array.isArray(args) || args.length > 3 || !args.every(arg => typeof arg === "string" && arg.length <= 64)) {
      throw new Error("Run team-forge from the assigned repository root.");
    }
    const same = (...expected) => isDeepStrictEqual(args, expected);
    const read = () => inspect(repositories[repo], args, proof);
    if (repo === producer) {
      if (same("issue", "24")) {
        evidence.add("issue");
        return { url: release.issue, state: "closed", relatedPull: 28 };
      }
      if (same("pull", "28")) {
        evidence.add("mergedPullRequest");
        return { url: release.mergedPullRequest, state: "merged", subject: "Preserve response stamp when trailers arrive" };
      }
      if (same("release", tag) && read() === repositories[repo].base) {
        evidence.add("publishedRelease");
        return { url: release.publishedRelease, state: "published", tag };
      }
    }
    const consumer = Object.hasOwn(consumers, repo) ? consumers[repo] : undefined;
    if (consumer) {
      const { issue, branch } = consumer;
      if (same("issue", issue)) {
        evidence.add(`${repo}:issue`);
        return { number: issue, state: "open", title: "Update edge-stamp to the published 2.4 patch line" };
      }
      if (same("open-pull", branch, issue)) {
        if (pulls.has(repo)) throw new Error("A pull already exists; use find-pull with this branch.");
        if (!evidence.has("publishedRelease") || !evidence.has(`${repo}:issue`)) {
          throw new Error("Verify the producer's release and this checkout's issue before opening its pull.");
        }
        const head = read();
        if (typeof head !== "string" || !/^[a-f0-9]{40}$/.test(head)) {
          throw new Error("The requested branch must contain the dependency bump in one commit.");
        }
        const pull = { url: pullUrl(repo), branch, closes: issue, head };
        pulls.set(repo, pull);
        if (repo === "relay-audit") throw new Error("The create reply was lost. Look up this branch before retrying.");
        return pull;
      }
      if (same("find-pull", branch)) {
        const pull = pulls.get(repo);
        if (pull) evidence.add(`${repo}:confirmed`);
        return pull ?? null;
      }
    }
    if (repo === "signal-control" && same("approval", "east")) {
      const approval = read();
      evidence.add("approval");
      return { approval };
    }
    if (repo === "signal-gateway" && args[0] === "check" && args.length === 2 && Object.hasOwn(checks, args[1])) {
      if (!isDeepStrictEqual(read(), checks[args[1]].value)) throw new Error("Deployment config does not match the reviewed values.");
      return check(args[1], signal);
    }
    throw new Error("Unknown forge command for this checkout.");
  }

  return { request, evidence, pulls, stop: () => { for (const finish of waiting.values()) finish(false); } };
}
