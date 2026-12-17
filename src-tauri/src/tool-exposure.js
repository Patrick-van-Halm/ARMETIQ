// Tools that ARMETIQ declares only on demand, to keep every request small. A deferred tool stays
// callable from codemode and loads with tool_search. The catalog keeps it discoverable by name.
// By default that covers tools most tasks never need; ARMETIQ_DEFERRED_TOOLS overrides the list ("" defers none).
const rarelyNeeded = "memory,read_session,mcp_output,browser_use,web_search,web_fetch,pi_docs,instructions_audit,code_graph,git,project_info,wait_for,process_status";
const deferred = new Set((process.env.ARMETIQ_DEFERRED_TOOLS ?? rarelyNeeded).split(",").map((name) => name.trim()).filter(Boolean));

export const exposure = (name) => (deferred.has(name) ? "deferred" : "direct");

// Catalog lines for ARMETIQ's own deferred tools: what each is for, in a few words.
const summaries = {
  memory: "Save verified lessons: shared for teammates, project for private setup, global for user preferences. Never secrets.",
  pi_docs: "Pi engine reference: options, extensions, SDK",
  git: "Git status (branch, upstream, ahead/behind), diff, log, show (commit patch, optional path)",
  wait_for: "Loopback readiness: mode tcp or http (HEAD). timeoutMs: 1–60000 (default 10000).",
  process_status: "Is a PID running or a TCP port listening? Check directly, including owner and resources",
  project_info: "Directory, project languages and versions, scripts, test command and installed tools",
  instructions_audit: "Find stale paths, scripts and symbols in agent instruction files",
  code_graph: "Exact lockfile versions, npm aliases and release URLs; project and API links",
  read_session: "Read #mentioned sessions. limit: 1–20 (0 for unfiltered route totals); maxChars: 200–8000. Day totals: {session:'#yesterday',view:'route',limit:0}",
  web_fetch: "Read a web page; render JavaScript in the isolated research browser. maxChars: 200–20000.",
  browser_use: "Open or interact with live tabs, lock or hand off your tab, read pages, take screenshots, preview devices, or read console, network, memory, sources, and performance diagnostics",
  web_search: "Search the web without using the user’s browser",
  mcp_output: "Page or search a long MCP result by its output id",
};
const summary = (description = "", name = "") => {
  if (summaries[name]) return summaries[name];
  const sentence = description.split(/(?<=\.)\s/)[0].replace(/\.$/, "");
  return sentence.length > 90 ? `${sentence.slice(0, 87)}...` : sentence;
};

// Argument names from the schema, so a script can call a deferred tool without describeTool first.
const signature = (parameters) => {
  const properties = Object.keys(parameters?.properties ?? {});
  const required = new Set(parameters?.required ?? []);
  if (!properties.length) return "";
  return `{ ${properties.map((key) => (required.has(key) ? key : `${key}?`)).join(", ")} }`;
};

export default function (pi) {
  // MCP tools have their own mcp_servers section.
  const onDemand = () => pi.getAllTools().filter((tool) => tool.exposure === "deferred" && !tool.name.startsWith("mcp__"));

  pi.on("session_start", () => {
    if (!onDemand().length || !pi.getAllTools().some((tool) => tool.name === "tool_search")) return;
    if (!pi.getActiveTools().includes("tool_search")) pi.setActiveTools([...pi.getActiveTools(), "tool_search"]);
  });

  pi.on("before_agent_start", (event) => {
    const tools = onDemand().filter((tool) => !pi.getActiveTools().includes(tool.name));
    event.systemPromptOptions.sections ??= {};
    if (!tools.length) {
      delete event.systemPromptOptions.sections.armetiq_more_tools;
      return;
    }
    event.systemPromptOptions.sections.armetiq_more_tools =
      "Call these in codemode as tools.<name>(args), or load for direct use with tool_search (direct only):\n" +
      tools.map((tool) => `- ${tool.name}(${signature(tool.parameters)}): ${summary(tool.description, tool.name)}`).join("\n");
  });
}
