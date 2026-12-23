// Identify the operation that satisfies each public task, not preparatory calls
// (e.g. windows before set_value), and don't inspect the answer or grader.
const phases = ["discovery", "execution", "efficiency", "recovery", "holdout"];

const byTarget = {
  code: ["find", "callers", "references", "callers", "diagnostics"],
  git: ["status", "show", "diff", "diff", "log"],
  memory: ["list", "save", "list", "forget", "save"],
  read_session: ["messages", "messages", "route", "messages", "messages"],
  read_skill: [["section", "full"], ["section", "full"], "section", "section", ["section", "full"]],
  pi_docs: [["search", "read"], ["search", "read"], "search", ["search", "read"], ["search", "read"]],
  mcp_output: [["search", "page"], ["search", "page"], "search", ["search", "page"], ["search", "page"]],
  browser_use: ["read", "switch_tab", "network", "console", "read"],
  computer_use: ["windows", "set_value", "read", "read", "click"],
  wait_for: ["tcp", "http", "http", "http", "http"],
  process_status: ["pid", "port", "port", "pid", "port"],
  checkout_mcp: ["inventory", "call", "call", "call", "call"],
  repo_steer: ["status", "send", "status", "status", "send"],
};

const graphSections = {
  architecture: "connections",
  dependencies: "dependencies",
  contracts: "contracts",
  evidence: "contracts",
  languages: "imports",
  imports: "imports",
  impact: "impact",
  changes: "changes",
  trace: "trace",
};

function graphAction(mode, phase, id) {
  // Unlike the original holdout, the architecture review traces saved-project
  // connections and does not ask for a locked package version.
  if (mode === "architecture" && id !== "tool-code_graph-architecture-review"
    && ["efficiency", "recovery", "holdout"].includes(phase)) return "dependencies";
  return Object.hasOwn(graphSections, mode) ? graphSections[mode] : undefined;
}

export function expectedActions({ target, phase, mode, id }) {
  // Discrimination scores avoidance of the entire tool family, not just one action.
  const index = phases.indexOf(phase);
  if (index < 0) return undefined;
  const action = target === "code_graph"
    ? graphAction(mode, phase, id)
    : Object.hasOwn(byTarget, target) ? byTarget[target][index] : undefined;
  return Array.isArray(action) ? [...action] : action && [action];
}
