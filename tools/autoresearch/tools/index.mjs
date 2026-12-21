import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { architecture } from "./architecture.mjs";
import { context } from "./context.mjs";
import { delegation } from "./delegation.mjs";
import { host } from "./host.mjs";
import { workspace } from "./workspace.mjs";

const phases = ["discovery", "execution", "efficiency", "recovery", "discrimination", "holdout"];
const cases = new Map();
const targets = new Set();
function register(target, factories, mode) {
  if (factories.length !== phases.length) throw new Error(`Invalid tool coverage for ${target}`);
  targets.add(target);
  for (const [index, phase] of phases.entries()) {
    const setup = factories[index];
    const split = phase === "holdout" ? "holdout" : "dev";
    const id = `tool-${target}-${mode === "architecture" ? "architecture-" : ""}${phase}`;
    if (cases.has(id) || typeof setup !== "function") throw new Error(`Duplicate or missing fixture: ${id}`);
    cases.set(id, { id, target, phase, split, setup, mode });
  }
}
for (const group of [workspace, context, host, delegation]) {
  for (const [target, factories] of Object.entries(group)) {
    register(target, factories, target === "code_graph" ? "contracts" : undefined);
  }
}
register("code_graph", architecture, "architecture");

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
  return { toolCount: targets.size, caseCount: flows.length, tools };
}

export function toolInventory(pack) {
  const selected = [...cases.values()].filter(({ target, mode }) =>
    pack === "tools" || pack === `tool:${target}` || (mode && pack === `tool:${target}:${mode}`));
  if (!selected.length) throw new Error(`Unknown tool pack ${pack}. Use --coverage to list tools.`);
  const result = { dev: { tools: [] }, holdout: { tools: [] } };
  for (const task of selected) result[task.split].tools.push(task.id);
  return result;
}

export function toolIdentity(id) {
  const { target, phase, mode } = cases.get(id);
  // Two-step protocols: outline/section, windows/read and discovery/batched lookup.
  const maxTargetCalls = ["read_skill", "computer_use", "checkout_mcp"].includes(target) ? 2 : 1;
  return { target, phase, ...(mode && { mode }), ...(phase === "efficiency" && { maxTargetCalls }) };
}

export async function setupTool(job, root, extensionsDir, executable, session, sandboxed = false) {
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  const task = cases.get(job.case);
  const fixture = await task.setup({ cwd, root, extensionsDir, executable, session, sandboxed });
  if (task.phase === "efficiency" && job.maxTargetCalls !== (fixture.maxTargetCalls ?? 1)) {
    await fixture.dispose?.();
    throw new Error(`Efficiency budget changed for ${task.target}.`);
  }
  return { cwd, ...fixture, session, target: task.target };
}
