// Tools that ARMETIQ declares only on demand, to keep every request small. A deferred tool stays
// callable from codemode and loads with tool_search. The catalog keeps it discoverable by name.
// By default that covers tools most tasks never need; ARMETIQ_DEFERRED_TOOLS overrides the list ("" defers none).
const rarelyNeeded = "read_session,mcp_output,browser_use,web_search,web_fetch,pi_docs,instructions_audit,api_contracts,git,project_info";
const deferred = new Set((process.env.ARMETIQ_DEFERRED_TOOLS ?? rarelyNeeded).split(",").map((name) => name.trim()).filter(Boolean));

export const exposure = (name) => (deferred.has(name) ? "deferred" : "direct");

// Catalog lines for ARMETIQ's own deferred tools: what each is for, in a few words.
const summaries = {
  pi_docs: "Pi engine reference: options, extensions, SDK",
  git: "Repository status, diffs, log and commits, cleaned",
  project_info: "Directory, project languages and versions, scripts, test command and installed tools",
  instructions_audit: "Find stale paths, scripts and symbols in agent instruction files",
  api_contracts: "Find HTTP routes, calls, env vars and topics with no counterpart",
  read_session: "Read #mentioned past sessions",
  web_fetch: "Read a public web page",
  browser_use: "Search, open or read a live page in the visible browser",
  web_search: "Search the web",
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
      "More tools, not declared here. In codemode call them as tools.<name>(args) with the arguments shown; " +
      "to call one directly, first load it with the tool_search tool, which codemode cannot call:\n" +
      tools.map((tool) => `- ${tool.name}(${signature(tool.parameters)}): ${summary(tool.description, tool.name)}`).join("\n");
  });
}
