import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const production = fileURLToPath(new URL("../../src-tauri/src", import.meta.url));
const sections = {
  connections: "Find project links. Select a stack project by ID.",
  dependencies: "Find direct packages, declaring manifests, npm aliases, lockfile versions and release URLs. Use file reads for transitive packages.",
  contracts: "Find HTTP routes, client calls and external hosts, environment variables and message topics. Omit query for an inventory.",
  imports: "List direct local file loads and includes across languages. Omit path to inventory. Runtime search paths are not inferred.",
  impact: "Follow transitive file edges. Requires path; defaults to incoming edges.",
  changes: "Compare changed files, symbols, contracts and affected tests by Git snapshot. Scope staged is HEAD to index; unstaged is index to worktree. Filter a file with query, not path. Use git for raw patches.",
  trace: "Find a call path between symbols. Provide from and to with path and symbol. Use code for individual references.",
};
const variants = {
  unified: { code_graph: Object.keys(sections) },
  grouped: {
    graph_projects: ["connections", "dependencies", "contracts"],
    graph_sources: ["imports", "impact", "changes"],
    graph_trace: ["trace"],
  },
  individual: Object.fromEntries(Object.keys(sections).map(section => [`graph_${section}`, [section]])),
};

// The first section is the implicit selection, except graph_sources always requires one.
export function graphSectionsByName(variant, native = true) {
  if (!Object.hasOwn(variants, variant)) throw new Error(`Unknown Code Graph variant: ${variant}.`);
  return Object.fromEntries(Object.entries(variants[variant]).flatMap(([name, modes]) => {
    const available = modes.filter(section => native || section === "contracts");
    return available.length ? [[name, available]] : [];
  }));
}

export const graphToolNames = (variant, native = true) => Object.keys(graphSectionsByName(variant, native));

function replaceOnce(source, pattern, replacement) {
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) throw new Error(`Code Graph materializer expected one source anchor: ${pattern}`);
  return source.replace(pattern, () => replacement);
}

// Emit the split registration into the copied module; keep the existing request validator
// and execution body so candidates differ only at the model-facing boundary.
function splitRegistrationSource() {
  return String.raw`
function graphTools() {
  return Object.entries(projectGraphAvailable() ? nativeTools : portableTools);
}

function graphDescription(name, modes) {
  if (modes.length === 1) return sectionHelp[modes[0]];
  return (name === "graph_projects" ? "Inspect project connections, direct packages and contracts. " : "Inspect direct loads, transitive file impact and Git changes. ") +
    modes.map(mode => "section=" + mode + ": " + sectionHelp[mode]).join(" ") + " Check diagnostics before inferring absence.";
}

function graphSchema(name, modes) {
  const properties = { ...graphParameters };
  if (modes.length > 1 || name === "graph_projects") {
    const choices = modes.map(mode => Type.Literal(mode));
    const description = name === "graph_sources" ? "Choose imports, impact or changes." : "Defaults to " + modes[0] + ".";
    const selector = choices.length === 1 ? Type.Literal(modes[0], { description }) : Type.Union(choices, { description });
    properties.section = name === "graph_sources" ? selector : Type.Optional(selector);
  }
  for (const key of new Set(modes.flatMap(mode => graphFields[mode]))) properties[key] = sourceParameters[key];
  if (modes.includes("impact") || modes.includes("changes")) {
    properties.depth = Type.Optional(Type.Integer({ minimum: 1, maximum: 5, description: "Default 2." }));
  }
  if (name === "graph_impact") properties.path = filePath;
  if (name === "graph_trace") Object.assign(properties, {
    from: endpoint, to: endpoint,
    depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 12, description: "Default 6." })),
  });
  return Type.Object(properties, { additionalProperties: false });
}

function graphToolRequest(input, name, modes, native) {
  const selectsSection = modes.length > 1 || name === "graph_projects";
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a Code Graph request object.");
  if (!selectsSection && Object.hasOwn(input, "section")) throw new Error("Unexpected Code Graph field: section.");
  if (name === "graph_sources" && input.section === undefined) throw new Error("Choose section imports, impact or changes.");
  const section = selectsSection && input.section !== undefined ? input.section : modes[0];
  if (!modes.includes(section)) throw new Error("Unsupported Code Graph section for " + name + ".");
  return graphRequest({ ...input, section }, native);
}

export function graphReadRules(active) {
  return graphTools().filter(([name]) => active.includes(name)).map(([name, modes]) => name + ": " + graphDescription(name, modes));
}

export function graphContractRule(pi) {
  const route = graphTools().find(([, modes]) => modes.includes("contracts"));
  const name = route[0];
  if (!pi.getActiveTools().includes(name) && !pi.getAllTools().some(tool => tool.name === name && tool.exposure === "deferred")) return "";
  const selector = name === "graph_projects" ? " with section=contracts" : "";
  return "Use " + name + selector + " to see which HTTP routes, environment variables and topics connect the repos before cross-repo changes or reviews. ";
}

export function registerCodeGraph(pi, readContracts, options = {}) {
  const native = projectGraphAvailable();
  // An explicit legacy deferral applies to the whole replacement family. New names may be deferred individually.
  for (const [name, modes] of graphTools()) pi.registerTool({
    name,
    exposure: exposure("code_graph") === "deferred" ? "deferred" : exposure(name),
    label: name.split("_").map(word => word[0].toUpperCase() + word.slice(1)).join(" "),
    description: graphDescription(name, modes),
    parameters: graphSchema(name, modes),`;
}

function splitGraphTool(source, variant) {
  const definitions = `const sectionHelp = ${JSON.stringify(sections)};\n` +
    `const nativeTools = ${JSON.stringify(graphSectionsByName(variant))};\n` +
    `const portableTools = ${JSON.stringify(graphSectionsByName(variant, false))};\n`;
  let output = replaceOnce(source, /graphPage, graphRequest, graphSections, scanProjects/g,
    "graphFields, graphPage, graphRequest, scanProjects");
  output = replaceOnce(output, /export function registerCodeGraph\(pi, readContracts, options = \{\}\) \{[\s\S]*?(?=\r?\n    async execute\()/g,
    definitions + splitRegistrationSource());
  return replaceOnce(output, /const request = graphRequest\(input, native\);/g,
    "const request = graphToolRequest(input, name, modes, native);");
}

function splitDeclarations(source) {
  let output = replaceOnce(source, /import \{ projectGraphAvailable \} from "\.\/tool-exposure\.js";/g,
    'import { graphReadRules } from "./graph-tool.js";');
  output = replaceOnce(output, /^  \["code_graph", [^\r\n]+\r?\n/gm, "");
  return replaceOnce(output, /ruleParts\.filter\(\(\[tool\]\) => !tool \|\| active\.includes\(tool\)\)\.map\(\(\[tool, part\]\) => tool === "code_graph"[^\r\n]+?\.join\(", "\)/g,
    '[...graphReadRules(active), ...ruleParts.filter(([tool]) => !tool || active.includes(tool)).map(([, part]) => part)].join(", ")');
}

const patches = {
  "graph-tool.js": splitGraphTool,
  "graph-query.js": source => replaceOnce(source, /^export const graphSections = Object\.keys\(fields\);/gm,
    "export const graphSections = Object.keys(fields);\nexport { fields as graphFields };"),
  "tool-declarations.js": splitDeclarations,
  "stack-coordinator.js": source => replaceOnce(replaceOnce(source, /import \{ registerCodeGraph \}/g,
    "import { graphContractRule, registerCodeGraph }"), /"Use code_graph with section=contracts [^\r\n]+?" \+/g,
    "graphContractRule(pi) +"),
  "acp-tool-server.js": (source, variant) => replaceOnce(source, /"code_graph"/g,
    graphToolNames(variant).map(name => JSON.stringify(name)).join(", ")),
};

// Use a fresh directory, so no production files or previous candidates can be overwritten.
// Copy the same extension surface that the harness fingerprints; unified is byte-identical.
export async function materializeGraphVariant(destination, variant, sourceDir = production) {
  graphSectionsByName(variant);
  const directory = resolve(destination);
  const entries = (await readdir(sourceDir, { withFileTypes: true })).filter(entry => entry.isFile() &&
    (entry.name.endsWith(".js") || ["speed-models.json", "armetiq-tools.json"].includes(entry.name)));
  if (entries.some(entry => entry.name === "graph-variant.js")) throw new Error("Expected a unified source directory.");
  const generated = new Map();
  if (variant !== "unified") {
    for (const [name, patch] of Object.entries(patches)) {
      generated.set(name, patch(await readFile(join(sourceDir, name), "utf8"), variant));
    }
    generated.set("graph-variant.js", `export default ${JSON.stringify(variant)};\n`);
  }
  await mkdir(directory);
  try {
    // Settle all copies before cleanup if any copy fails.
    const results = await Promise.allSettled([
      ...entries.filter(entry => !generated.has(entry.name)).map(entry => copyFile(join(sourceDir, entry.name), join(directory, entry.name))),
      ...Array.from(generated, ([name, contents]) => writeFile(join(directory, name), contents)),
    ]);
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
    return directory;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
