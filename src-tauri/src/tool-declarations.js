// What the model sees of Pi's prompt and tools, revised for ARMETIQ. Pi keeps its own schemas and
// execution; only the system messages sent with each request change. Every byte here is resent on
// every model turn, so descriptions say only what changes the model's choice or call.

const ruleParts = [
  ["code", "code for supported language symbols"], [null, "grep for text and regex"], [null, "find for globs"], [null, "ls for directory entries"],
  [null, "read for file contents (pattern for matching blocks of one known file)"], ["project_info", "project_info for languages, scripts and the test command"],
  ["git", "git for repository status, diffs and history"], ["check", "check for configured test, lint or build commands; do not guess a checker"],
];
export const readRule = (active = []) => `Choose by evidence: ${ruleParts.filter(([tool]) => !tool || active.includes(tool)).map(([, part]) => part).join(", ")}, bash for running programs when you need their output. Never list, search or view files through the shell. Reuse search results; refine the scope or pattern if more evidence is needed.`;
export const scopeRule = "Read the affected code first. Before every change, stop at the first option that fully solves the task: skip unnecessary work; reuse code in the project; use the standard library; use a native platform feature; use an installed dependency; use one clear line; otherwise write the minimum that works. Fix the cause and leave unrelated code, tests and formatting alone. Preserve validation, security and accessibility.";
export const testRule = "Test to verify that the requested behavior works and stays working, never to raise a coverage metric. Stop at the first sufficient option: skip tests for behavior outside the codebase or not maintained by the project (test our integration, not the dependency); skip new tests for straightforward, low-risk changes; run an existing test if it catches the relevant failure; extend an existing case if it can catch that failure with a small change; otherwise add the smallest focused test for the at-risk behavior. Honor explicit test requests and always run required checks.";
// Each model turn resends the whole context, so fewer turns cost fewer tokens and less time.
export const turnRule = "Work in few turns: gather everything you need in one batch, make all edits in one call or script, run the check once, then reply.";

// The tools section repeats the declarations, the docs section points at engine files that pi_docs
// serves, and skills load through read_skill.
const preamble = "You are ARMETIQ, a coding agent in the user's workspace. Help users inspect files, run commands, and modify code.";
const skillLoad = "Use the read tool to load a skill's file when the task matches its description.";
export function reviseSections(sections, skillReader) {
  if (!sections || typeof sections !== "object") return sections;
  const { tools: _tools, docs: _docs, ...rest } = sections;
  if (typeof rest.preamble === "string") rest.preamble = preamble;
  // Pi's generic reply rules; response_style states ARMETIQ's own.
  if (typeof rest.rules === "string" && typeof rest.response_style === "string") {
    rest.rules = rest.rules.replace("- Be concise in your responses\n", "").replace("- Show file paths clearly when working with files\n", "");
  }
  if (skillReader && typeof rest.skills === "string") {
    rest.skills = rest.skills.replace(skillLoad, "If a matching skill is not already in context, load it with read_skill.");
  }
  return rest;
}

const readLead = "Read a text file or image. Text is capped at 2000 lines or 50KB; pass offset (1-based line) and limit for a range or to continue";
const codemode = [
  "Run JavaScript in QuickJS (top-level await/return; no Node, files, network or timers). Parallelize independent calls with Promise.allSettled; sequence dependent or conflicting calls. Filter large results here. Call a single tool directly; use read for file contents, not shell.",
  "- `await tools.<name>(args)` returns the tool's result (a string unless its declaration says otherwise) and rejects on failure. Check rejections, bash exit_code and MCP isError and keep the exact error; never report success just because a call resolved.",
  "- Label each batch result by path or request. Keep successes even when others fail; stringify rejection reasons with String(reason) before returning. Retry only missing results, using the direct tool for one item.",
  "- Output with return, text(value) or console.log; return only what you need, or a short diagnostic when nothing matches.",
  "- An optional first line `// @options: {\"max_output_tokens\": 10000, \"timeout_ms\": 60000}` sets limits; store(key, value) and load(key) keep JSON across calls.",
  "- Tools not declared directly are callable here too. ALL_TOOLS, `await searchTools(query)` and `await describeTool(name)` are globals, not tools.* methods.",
].join("\n");
// Pi exposes these to the model only; a script that calls tools.<name> for them fails.
const directOnly = ["subagent", "ask", "armetiq_loop_verdict"];
const descriptions = new Map([
  ["read", `${readLead}.`],
  ["bash", "Run a program for its output and exit code. For exact stdout (including test output), use this tool. Not for file lookup or edits. If clipped, read the saved log."],
  ["edit", "Replace exact text in existing files. Each edits[].oldText must match its original file exactly once and not overlap another; keep it short. Put every change in one call; edits[].path targets another file."],
  ["write", "Create or overwrite a whole file; parent folders are created. Use edit for changes to an existing file."],
  ["tool_search", "Load tools listed under More tools, or MCP tools, by name or topic. Matches become callable directly from the next call."],
]);

// Shorter parameter notes for Pi's built-in schemas.
const parameterNotes = {
  read: { path: "File path", offset: "First line, 1-based", limit: "Line count", more: "Other files, as path or path:start-end", pattern: "Regex; only matching lines, inside their enclosing blocks" },
  bash: { command: "Shell command", timeout: "Seconds; no default" },
  edit: { path: "File path", edits: "Replacements, each matched against the original file" },
  write: { path: "File path", content: "Whole file content" },
  grep: { pattern: "Regex, or plain text with literal", path: "File or folder; default .", glob: "File filter: *.ts, or src/**/*.ts",
    ignoreCase: "Case-insensitive", literal: "Match pattern as plain text", context: "Lines around each match", limit: "Default 20" },
  find: { pattern: "Glob: *.ts at any depth, or src/**/*.ts", path: "Folder; default .", limit: "Default 20" },
  ls: { path: "Folder; default .", limit: "Default 20" },
  tool_search: { query: "Tool name or topic", limit: "Default 8" },
};
const editItemNotes = { oldText: "Exact text that occurs once", newText: "Replacement text", path: "Other file; default path" };
function withNotes(name, parameters) {
  const notes = parameterNotes[name];
  if (!notes || !parameters?.properties) return parameters;
  const properties = { ...parameters.properties };
  for (const [key, description] of Object.entries(notes)) {
    if (properties[key]) properties[key] = { ...properties[key], description };
  }
  const items = properties.edits?.items;
  if (items?.properties) {
    properties.edits = { ...properties.edits, items: { ...items, properties: Object.fromEntries(Object.entries(items.properties)
      .map(([key, value]) => [key, editItemNotes[key] ? { ...value, description: editItemNotes[key] } : value])) } };
  }
  return { ...parameters, properties };
}

// Declares a choice of string constants as one enum. It accepts the same values in fewer bytes.
export function compactSchema(schema) {
  if (Array.isArray(schema)) return schema.map(compactSchema);
  if (!schema || typeof schema !== "object") return schema;
  const choices = schema.anyOf;
  if (Array.isArray(choices) && choices.length > 1 && choices.every((choice) =>
    choice?.type === "string" && typeof choice.const === "string" && Object.keys(choice).length === 2)) {
    const { anyOf: _anyOf, ...rest } = schema;
    return { ...rest, type: "string", enum: choices.map((choice) => choice.const) };
  }
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, compactSchema(value)]));
}

// Codemode appends a "Codemode: tools.x(args) resolves to ..." line to each declaration; keep it.
// A string result is the default the codemode description states, so only other result types are kept.
const codemodeSuffix = (description) => {
  const suffix = /\n\nCodemode: [^\n]*$/.exec(description)?.[0] ?? "";
  return suffix.endsWith(" resolves to a string.") ? "" : suffix;
};
// The models line names an engine path, so it is taken from the engine's own description.
const modelsLine = (description) => /^- `models`:[^\n]*$/m.exec(description)?.[0];

function describe(tool, active) {
  if (tool.name === "codemode") {
    const code = active.includes("code") && !tool.description.includes("code(args:")
      ? "tools.code does semantic lookup; describeTool(\"code\") gives its arguments." : "";
    const direct = directOnly.filter((name) => active.includes(name));
    const only = direct.length ? `- Call ${direct.join(", ")} directly; scripts cannot.` : "";
    return [codemode, only, modelsLine(tool.description), code && `\n${code}`].filter(Boolean).join("\n");
  }
  const replacement = tool.name === "read" && active.includes("code")
    ? `${readLead}; use code for supported language symbols.`
    : tool.name === "bash" && active.includes("check") ? `${descriptions.get("bash")} For a test, lint or build verdict, use check.` : descriptions.get(tool.name);
  if (replacement) return replacement + codemodeSuffix(tool.description);
  const suffix = /\n\nCodemode: [^\n]*$/.exec(tool.description ?? "")?.[0];
  return suffix ? tool.description.slice(0, -suffix.length) + codemodeSuffix(tool.description) : tool.description;
}

export function reviseDeclaration(declared, active) {
  const tool = declared.parameters ? { ...declared, parameters: compactSchema(declared.parameters) } : declared;
  return { ...tool, description: describe(tool, active), parameters: withNotes(tool.name, tool.parameters) };
}

export function reviseSystemMessages(messages, active) {
  return messages.map((original) => {
    if (original.role !== "system") return original;
    const message = original.sections ? { ...original, sections: reviseSections(original.sections, active.includes("read_skill")) } : original;
    if (!message.toolsAdded?.length) return message;
    return { ...message, toolsAdded: message.toolsAdded.map((tool) => reviseDeclaration(tool, active)) };
  });
}
