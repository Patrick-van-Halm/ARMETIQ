// Production selectors, not benchmark pack names or tool-specific modifiers.
export const actionsByTool = Object.freeze({
  browser_use: Object.freeze([
    "search", "open", "new_tab", "tabs", "switch_tab", "close_tab", "show", "lock", "release", "read",
    "console", "network", "memory", "sources", "performance", "emulate", "screenshot", "click", "type",
    "press", "scroll", "select",
  ]),
  checkout_mcp: Object.freeze(["inventory", "call"]),
  code: Object.freeze([
    "servers", "outline", "find", "body", "references", "callers", "callees", "implementations", "context",
    "diagnostics", "rename", "fixes", "fix", "tests", "pattern", "definition",
  ]),
  code_graph: Object.freeze(["connections", "dependencies", "contracts", "imports", "impact", "changes", "trace"]),
  computer_use: Object.freeze(["windows", "read", "click", "set_value", "screenshot"]),
  git: Object.freeze(["status", "diff", "log", "show"]),
  mcp_output: Object.freeze(["search", "page"]),
  memory: Object.freeze(["save", "list", "forget"]),
  pi_docs: Object.freeze(["search", "read"]),
  process_status: Object.freeze(["pid", "port"]),
  read_session: Object.freeze(["messages", "route"]),
  read_skill: Object.freeze(["outline", "section", "full"]),
  repo_steer: Object.freeze(["send", "status"]),
  wait_for: Object.freeze(["tcp", "http"]),
});

const selectors = {
  code_graph: "section",
  memory: "operation",
  read_session: "view",
  wait_for: "mode",
};

const own = (input, field) => Object.hasOwn(input, field) ? input[field] : undefined;
const inRange = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;

function textAction(value, maxLength, present, omitted) {
  if (value === undefined) return omitted;
  return typeof value === "string" && inRange(value.length, maxLength) ? present : "unknown";
}

function defaultAction(name, input, context) {
  switch (name) {
    case "code_graph": return context?.nativeGraph === true ? "connections" : "contracts";
    case "read_session": return own(input, "session") === "#yesterday" ? "route" : "messages";
    case "read_skill": return "outline";
    default: return undefined;
  }
}

// Classify the attempted operation, not the validity of the rest of the call.
// Never emit an argument unless it exactly equals a canonical action.
export function actionFor(name, input, context = {}) {
  if (typeof name !== "string" || !Object.hasOwn(actionsByTool, name)) return undefined;
  if (!input || typeof input !== "object" || Array.isArray(input)) return "unknown";

  if (name === "checkout_mcp") {
    const target = own(input, "name");
    if (target === undefined) return "inventory";
    return typeof target === "string" && /^mcp__\w[\w-]*$/.test(target) ? "call" : "unknown";
  }
  if (name === "mcp_output") return textAction(own(input, "search"), 500, "search", "page");
  if (name === "pi_docs") return textAction(own(input, "query"), 200, "search", "read");
  if (name === "repo_steer") return textAction(own(input, "message"), 16_000, "send", "status");
  if (name === "process_status") {
    const hasPid = Object.hasOwn(input, "pid");
    const hasPort = Object.hasOwn(input, "port");
    if (hasPid === hasPort) return "unknown";
    if (hasPid && inRange(input.pid, 2_147_483_647)) return "pid";
    return hasPort && inRange(input.port, 65_535) ? "port" : "unknown";
  }

  const field = own(selectors, name) ?? "action";
  const value = own(input, field);
  const action = value === undefined ? defaultAction(name, input, context) : value;
  return actionsByTool[name].includes(action) ? action : "unknown";
}
