import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { graphSectionsByName, graphToolNames, materializeGraphVariant } from "./graph-variants.mjs";

// Pi supplies TypeBox. Keep registration tests offline while preserving the schema shape
// used by Pi and the deferred catalog. Execute directly to test validation beyond the schema.
const schemaModule = `export const Type = {
  String: options => ({ type: "string", ...options }),
  Integer: options => ({ type: "integer", ...options }),
  Boolean: options => ({ type: "boolean", ...options }),
  Literal: (value, options) => ({ const: value, ...options }),
  Union: (anyOf, options) => ({ anyOf, ...options }),
  Optional: schema => ({ ...schema, optional: true }),
  Object: (properties, options) => ({ type: "object", properties, required: Object.keys(properties)
    .filter(key => !properties[key].optional), ...options }),
};`;

async function isolated(t) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-graph-variants-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keys = ["ARMETIQ_GRAPH_HELPER", "ARMETIQ_GRAPH_TUNNEL", "ARMETIQ_SERVER_BRIDGE", "ARMETIQ_DEFERRED_TOOLS"];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  const loader = registerHooks({
    resolve(name, context, next) {
      return next(name === "typebox" ? `data:text/javascript,${encodeURIComponent(schemaModule)}` : name, context);
    },
  });
  t.after(() => {
    loader.deregister();
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  return root;
}

const load = (directory, file) => import(pathToFileURL(join(directory, file)).href);

function register(graph, reportContracts = async () => ({ scope: "test workspace", findings: [] })) {
  const tools = {};
  const pi = { registerTool(tool) { tools[tool.name] = tool; } };
  graph.registerCodeGraph(pi, reportContracts);
  return tools;
}

const execute = (tool, args, cwd) => tool.execute("test", args, undefined, undefined, { cwd });
async function rejects(tool, input, pattern) {
  const result = await execute(tool, input);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, pattern);
}

const grouped = {
  graph_projects: ["connections", "dependencies", "contracts"],
  graph_sources: ["imports", "impact", "changes"],
  graph_trace: ["trace"],
};
const individual = {
  graph_connections: ["connections"], graph_dependencies: ["dependencies"], graph_contracts: ["contracts"],
  graph_imports: ["imports"], graph_impact: ["impact"], graph_changes: ["changes"], graph_trace: ["trace"],
};

test("materializes a byte-identical unified extension baseline in a fresh directory", async t => {
  const root = await isolated(t);
  const directory = await materializeGraphVariant(join(root, "unified"), "unified");
  const source = new URL("../../src-tauri/src/", import.meta.url);
  const names = (await readdir(source, { withFileTypes: true })).filter(entry => entry.isFile() &&
    /(?:\.js$|^speed-models\.json$|^armetiq-tools\.json$)/.test(entry.name)).map(entry => entry.name);
  assert.deepEqual((await readdir(directory)).sort(), names.sort());
  for (const name of names) assert.deepEqual(await readFile(join(directory, name)), await readFile(new URL(name, source)), name);
  const graph = await load(directory, "graph-tool.js");
  assert.deepEqual(Object.keys(register(graph)), ["code_graph"]);
  await assert.rejects(materializeGraphVariant(directory, "grouped"), { code: "EEXIST" });
  await assert.rejects(materializeGraphVariant(join(root, "typo"), "typo"), /Unknown Code Graph variant/);
});

test("split registrations share execution and validation, with fields limited to the declared graph modes", async t => {
  const root = await isolated(t);
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  execFileSync("git", ["init", "--quiet"], { cwd });
  await writeFile(join(cwd, "entry.js"), 'import "./dependency.js";\n');
  await writeFile(join(cwd, "dependency.js"), "export {};\n");
  process.env.ARMETIQ_GRAPH_HELPER = "not-invoked";
  for (const [variant, expected] of Object.entries({ grouped, individual })) {
    const directory = await materializeGraphVariant(join(root, variant), variant);
    assert.equal(await readFile(join(directory, "graph-variant.js"), "utf8"), `export default "${variant}";\n`);
    const graph = await load(directory, "graph-tool.js");
    const declarations = await load(directory, "tool-declarations.js");
    assert.deepEqual(graphSectionsByName(variant), expected);
    const calls = [];
    const tools = register(graph, async (_signal, project) => {
      calls.push(project);
      return { findings: [], scope: "selected stack project" };
    });
    assert.deepEqual(Object.keys(tools), graphToolNames(variant));
    for (const [name, tool] of Object.entries(tools)) {
      assert.equal(tool.exposure, "direct");
      const selector = tool.parameters.properties.section;
      if (name === "graph_projects" || name === "graph_sources") {
        assert.deepEqual(selector.anyOf.map(choice => choice.const), expected[name]);
      } else {
        assert.equal(selector, undefined);
        await rejects(tool, { section: expected[name][0] }, /Unexpected Code Graph field: section/);
      }
      const choice = declarations.readRule([name]);
      assert.deepEqual(choice.match(/\bgraph_[a-z]+\b/g), [name]);
      assert.doesNotMatch(choice, /\bcode_graph\b/);
    }
    const project = variant === "grouped" ? tools.graph_projects : tools.graph_contracts;
    const contracts = variant === "grouped" ? { section: "contracts" } : {};
    const result = await execute(project, { ...contracts, project: " 2:consumer " }, cwd);
    assert.equal(result.isError, false);
    assert.match(result.content[0].text, /^contracts — selected stack project/);
    assert.deepEqual(calls, ["2:consumer"]);
    assert.deepEqual(Object.keys(project.parameters.properties), ["project", "query", "offset", ...Object.keys(contracts)]);
    await rejects(project, { ...contracts, depth: 3 }, /Unexpected Code Graph field: depth/);

    const trace = tools.graph_trace;
    assert.deepEqual(trace.parameters.required, ["from", "to"]);
    assert.equal(trace.parameters.properties.depth.maximum, 12);
    await rejects(trace, {}, /Trace requires from/);
    await rejects(trace, { from: { path: "../entry.js", symbol: "entry" }, to: { path: "dependency.js", symbol: "dependency" } }, /without traversal/);

    const sources = variant === "grouped" ? tools.graph_sources : tools.graph_imports;
    const imports = variant === "grouped" ? { section: "imports" } : {};
    const scan = await execute(sources, { ...imports, path: "entry.js", direction: "out" }, cwd);
    assert.equal(scan.isError, false, scan.content[0].text);
    assert.match(scan.content[0].text, /entry\.js[^\r\n]+dependency\.js/);
    if (variant === "grouped") {
      assert.deepEqual(sources.parameters.required, ["section"]);
      assert.equal(sources.parameters.properties.depth.maximum, 5);
      assert.deepEqual(Object.keys(sources.parameters.properties).sort(),
        ["byTarget", "depth", "direction", "filesOnly", "offset", "path", "project", "query", "scope", "section"]);
      await rejects(project, { section: "imports" }, /Unsupported Code Graph section for graph_projects/);
      await rejects(sources, {}, /Choose section/);
      await rejects(sources, { section: "contracts" }, /Unsupported Code Graph section for graph_sources/);
      await rejects(sources, { section: "changes", path: "entry.js" }, /Unexpected Code Graph field: path/);
    } else {
      assert.deepEqual(tools.graph_impact.parameters.required, ["path"]);
      assert.equal(tools.graph_impact.parameters.properties.depth.maximum, 5);
      assert.equal(sources.parameters.properties.depth, undefined);
      await rejects(tools.graph_impact, { path: "entry.js", depth: 6 }, /Expected depth/);
      await rejects(tools.graph_changes, { filesOnly: true, depth: 2 }, /Omit depth/);
    }
  }
});

test("contracts-only hosts never advertise native graph actions and preserve explicit deferral", async t => {
  const root = await isolated(t);
  // A tunnel without its bridge does not make the native graph available.
  process.env.ARMETIQ_GRAPH_TUNNEL = "unused";
  for (const [variant, name, deferral] of [
    ["grouped", "graph_projects", "code_graph"],
    ["individual", "graph_contracts", "graph_contracts"],
  ]) {
    process.env.ARMETIQ_DEFERRED_TOOLS = deferral;
    const directory = await materializeGraphVariant(join(root, variant), variant);
    const graph = await load(directory, "graph-tool.js");
    const declarations = await load(directory, "tool-declarations.js");
    const tools = register(graph);
    assert.deepEqual(graphSectionsByName(variant, false), { [name]: ["contracts"] });
    assert.deepEqual(Object.keys(tools), [name]);
    const tool = tools[name];
    assert.equal(tool.exposure, "deferred");
    assert.deepEqual(Object.keys(tool.parameters.properties),
      variant === "grouped" ? ["project", "query", "offset", "section"] : ["project", "query", "offset"]);
    if (variant === "grouped") assert.equal(tool.parameters.properties.section.const, "contracts");
    assert.match((await execute(tool, {})).content[0].text, /^contracts — /);
    await rejects(tool, { section: "connections" }, variant === "grouped" ? /Unsupported Code Graph section/ : /Unexpected Code Graph field/);
    const rule = declarations.readRule(graphToolNames(variant));
    const handlers = {};
    const pi = { getActiveTools: () => [], getAllTools: () => Object.values(tools), on(event, handler) { handlers[event] = handler; } };
    (await load(directory, "tool-exposure.js")).default(pi);
    const event = { systemPromptOptions: {} };
    handlers.before_agent_start(event);
    const messages = [rule, graph.graphContractRule(pi), event.systemPromptOptions.sections.armetiq_more_tools];
    for (const text of messages) {
      assert.deepEqual(text.match(/\bgraph_[a-z]+\b/g), [name]);
      assert.doesNotMatch(text, /\bcode_graph\b|\bdependencies\b|\bgraph_sources\b/);
    }
    assert.equal(graph.graphContractRule({ ...pi, getAllTools: () => [] }), "");
  }
});
