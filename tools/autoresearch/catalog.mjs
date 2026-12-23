import { exercises } from "./polyglot.mjs";
import { languages } from "./research.mjs";
import { extraStack } from "./stack.mjs";
import { extraProjects } from "./upstream-extra.mjs";
import { toolIdentity, toolInventory } from "./tools/index.mjs";

const core = {
  dev: {
    projects: ["commander-unicode-variadics", "dayjs-invalid-timezone"],
    stack: ["edge-stamp-release-evidence", "downstream-issue-pr-rollout"],
  },
  holdout: {
    projects: ["ini-whitespace-only-lines", "marked-loose-task-checkbox"],
    stack: ["stack-direct-rename", "repo-parallel-deployment-checks"],
  },
};

export const packs = ["all", "core", "upstream", "stack", ...Object.keys(exercises), "research", ...Object.keys(languages)];
export const rounds = 3;

export function inventory(pack = "all") {
  if (pack === "tools" || pack.startsWith("tool:")) return toolInventory(pack);
  if (!packs.includes(pack)) throw new Error(`Unknown pack. Choose ${packs.join(", ")}.`);
  const include = name => pack === "all" || pack === name;
  function splitCases(split) {
    const projects = include("upstream") || pack === "core" ? [...core[split].projects] : [];
    const stack = include("stack") || pack === "core" ? [...core[split].stack] : [];
    if (include("upstream")) projects.push(...Object.keys(extraProjects).filter(id => extraProjects[id].split === split));
    if (include("stack")) stack.push(...extraStack[split]);
    const polyglot = Object.entries(exercises).flatMap(([name, tasks]) => include(name) ? tasks[split] : []);
    const suites = { projects, stack, polyglot };
    for (const [name, { tasks }] of Object.entries(languages)) {
      if (include(name) || pack === "research") suites[name] = Object.keys(tasks).filter(id => tasks[id].split === split);
    }
    return suites;
  }
  return { dev: splitCases("dev"), holdout: splitCases("holdout") };
}

// The scorer and runner must agree on every expected attempt, including failed rounds.
export function jobsFor(split, pack) {
  const cases = inventory(pack)[split];
  const action = /^tool:\w+:action:(\w+)$/.exec(pack)?.[1];
  if (cases.tools?.length === 0) throw new Error(`No ${split} cases for ${pack}.`);
  const jobs = [];
  for (let round = 1; round <= rounds; round++) {
    for (const [suite, ids] of Object.entries(cases)) {
      for (const id of ids) jobs.push({
        suite, case: id, variant: suite === "stack" ? "current" : "production", round,
        ...(suite === "tools" && toolIdentity(id, action)),
      });
    }
  }
  return jobs;
}
