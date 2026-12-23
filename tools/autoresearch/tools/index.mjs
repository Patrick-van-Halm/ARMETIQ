import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { actionsByTool } from "../subtools.mjs";
import { expectedActions } from "./action-expectations.mjs";
import { changes, trace } from "./graph-semantic-cases.mjs";
import { languages } from "./graph-language-cases.mjs";
import { imports, impact } from "./graph-import-cases.mjs";
import { architecture, dependencies, impactReview } from "./architecture.mjs";
import { context } from "./context.mjs";
import { delegation } from "./delegation.mjs";
import { host } from "./host.mjs";
import { evidence, routeReview, workspace } from "./workspace.mjs";

const phases = ["discovery", "execution", "efficiency", "recovery", "discrimination", "holdout"];
const cases = new Map();
const targets = new Set();
function register(target, factories, mode) {
  if (factories.length !== phases.length) throw new Error(`Invalid tool coverage for ${target}`);
  targets.add(target);
  for (const [index, phase] of phases.entries()) {
    const setup = factories[index];
    const split = phase === "holdout" ? "holdout" : "dev";
    const id = `tool-${target}-${mode && mode !== "contracts" ? `${mode}-` : ""}${phase}`;
    if (cases.has(id) || typeof setup !== "function") throw new Error(`Duplicate or missing fixture: ${id}`);
    cases.set(id, { id, target, phase, split, setup, mode });
  }
}
for (const group of [workspace, context, host, delegation]) {
  for (const [target, factories] of Object.entries(group)) {
    register(target, factories, target === "code_graph" ? "contracts" : undefined);
  }
}
register("code_graph", evidence, "evidence");
const nativeModes = { architecture, dependencies, imports, impact, languages, changes, trace };
for (const [mode, fixtures] of Object.entries(nativeModes)) register("code_graph", fixtures, mode);

export const needsGraphHelper = mode => Object.hasOwn(nativeModes, mode);

export function coverage() {
  const flows = [...cases.values()];
  const tools = Object.fromEntries([...targets].sort().map(target => {
    const owned = flows.filter(item => item.target === target);
    const positive = owned.filter(item => item.phase !== "discrimination");
    return [target, {
      devUse: positive.filter(item => item.split === "dev").length,
      holdoutUse: positive.filter(item => item.split === "holdout").length,
      avoid: owned.length - positive.length, total: owned.length,
    }];
  }));
  const actions = {};
  for (const [target, names] of Object.entries(actionsByTool)) {
    for (const name of names) {
      const tasks = flows.filter(task => task.target === target && expectedActions(task)?.includes(name));
      actions[`${target}:${name}`] = {
        dev: tasks.filter(task => task.split === "dev").map(task => task.id),
        holdout: tasks.filter(task => task.split === "holdout").map(task => task.id),
      };
    }
  }
  return { toolCount: targets.size, caseCount: flows.length, tools, actions };
}

// Separate validation packs keep consumed holdouts out of new comparisons.
const reviews = new Map([["architecture", impactReview], ["contracts", routeReview]].map(([mode, setup]) => {
  const id = `tool-code_graph-${mode}-review`;
  return [id, { id, target: "code_graph", phase: "holdout", mode, setup }];
}));

export function toolInventory(pack) {
  for (const review of reviews.values()) {
    const original = `tool:code_graph:${review.mode}`;
    if (pack === `${original}:review`) return { dev: toolInventory(original).dev, holdout: { tools: [review.id] } };
  }
  const action = /^tool:(\w+):action:(\w+)$/.exec(pack);
  if (action) {
    const [, target, name] = action;
    const tasks = coverage().actions[`${target}:${name}`];
    if (!tasks) throw new Error("Unknown tool action. Use --coverage to list actions.");
    const avoid = [...cases.values()].filter(task => task.target === target && task.phase === "discrimination" &&
      tasks.dev.some(id => cases.get(id).mode === task.mode));
    return {
      dev: { tools: [...tasks.dev, ...avoid.map(task => task.id)] },
      holdout: { tools: tasks.holdout },
    };
  }
  const selected = [...cases.values()].filter(({ target, mode }) =>
    pack === "tools" || pack === `tool:${target}` || (mode && pack === `tool:${target}:${mode}`));
  if (!selected.length) throw new Error(`Unknown tool pack ${pack}. Use --coverage to list tools.`);
  const result = { dev: { tools: [] }, holdout: { tools: [] } };
  for (const task of selected) result[task.split].tools.push(task.id);
  return result;
}

export function toolIdentity(id, action) {
  const { target, phase, mode } = cases.get(id) ?? reviews.get(id);
  // Two-step protocols: outline/section, windows/read and discovery/batched lookup.
  const maxTargetCalls = ["read_skill", "computer_use", "checkout_mcp"].includes(target) ? 2 : 1;
  const actions = expectedActions({ id, target, phase, mode });
  return { target, phase, ...(actions && { expectedActions: action ? [action] : actions }), ...(mode && { mode }), ...(phase === "efficiency" && { maxTargetCalls }) };
}

export async function setupTool(job, root, extensionsDir, executable, session, sandboxed = false) {
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  const task = cases.get(job.case) ?? reviews.get(job.case);
  const fixture = await task.setup({ cwd, root, extensionsDir, executable, session, sandboxed });
  if (task.phase === "efficiency" && job.maxTargetCalls !== (fixture.maxTargetCalls ?? 1)) {
    await fixture.dispose?.();
    throw new Error(`Efficiency budget changed for ${task.target}.`);
  }
  return { cwd, ...fixture, session, target: task.target, expectedActions: job.expectedActions };
}
