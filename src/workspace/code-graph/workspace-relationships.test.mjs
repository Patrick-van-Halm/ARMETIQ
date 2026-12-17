import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { test } from "node:test";

// Match Vite's extensionless source imports for this model-only check.
const imports = registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier.startsWith(".") &&
        !extname(specifier) &&
        context.parentURL?.includes("/src/")
        ? `${specifier}.ts`
        : specifier,
      context,
    );
  },
});
const { buildCodeGraph } = await import("./code-graph-model.ts");
const { cardLines } = await import("./graph-paths.ts");
const { buildWorkspaceMap, mapSummaries } = await import(
  "./map/workspace-map-model.ts"
);
const { buildWorkspaceGraph, scopeWorkspaceGraph } = await import(
  "./workspace-graph-model.ts"
);
const { buildWorkspaceRelationships } = await import(
  "./workspace-relationships.ts"
);
imports.deregister();

function scan(label, values = {}) {
  return {
    label,
    target: "local",
    path: `/work/${label}`,
    files: [],
    imports: [],
    relationships: [],
    externalPackages: [],
    truncated: false,
    error: null,
    ...values,
  };
}

function dependency(version) {
  return { ecosystem: "Npm", name: "sigma", version, spec: `^${version}` };
}

function edgeOf(graph, source, target, kind) {
  const key = graph.findEdge(
    source,
    target,
    (_, attributes, from, to) =>
      from === source && to === target && attributes.kind === kind,
  );
  return key && graph.getEdgeAttributes(key);
}

test("folder overview bundles imports by direction and kind without losing the underlying Cards links", () => {
  const a = "src/ui/a.ts";
  const b = "src/ui/b.ts";
  const model = "src/core/model.ts";
  const type = "src/core/types.ts";
  const repo = scan("app", {
    files: [a, b, model, type, "src/elsewhere/c.ts", "src/elsewhere/d.ts"],
    imports: [
      { file: a, line: 1, text: 'import { model } from "../core/model";' },
      { file: a, line: 2, text: 'import type { State } from "../core/types";' },
      { file: b, line: 1, text: 'import { model } from "../core/model";' },
      { file: model, line: 1, text: 'import { b } from "../ui/b";' },
      { file: "src/elsewhere/c.ts", line: 1, text: 'import { d } from "./d";' },
    ],
  });
  const relationships = buildWorkspaceRelationships([repo], []);
  const map = buildWorkspaceMap(relationships);
  const detail = buildCodeGraph([repo], relationships, "0:src");
  const [ui, core] = ["0:src/ui", "0:src/core"];
  const runtime = edgeOf(map, ui, core, "import");
  const types = edgeOf(map, ui, core, "type-import");
  assert.equal(runtime.count, 2);
  assert.equal(types.count, 1);
  assert.ok(runtime.weight > types.weight && runtime.size > types.size);
  assert.equal(edgeOf(map, core, ui, "import").count, 1);
  assert.match(
    map.getNodeAttribute("0:src/elsewhere", "detail"),
    /Imports within folder: 1/,
  );
  assert.deepEqual(
    new Set(
      detail.edges.map(({ source, target, kind, label }) => ({
        source,
        target,
        kind,
        label,
      })),
    ),
    new Set([
      { source: ui, target: core, kind: "import", label: runtime.label },
      { source: ui, target: core, kind: "type-import", label: types.label },
      { source: core, target: ui, kind: "import", label: "1 import" },
    ]),
  );
  assert.match(
    cardLines(detail.edges).find(
      (edge) => edge.source === ui && edge.target === core,
    ).label,
    /2 imports · 1 type import/,
  );
  assert.ok(map.hasNode(ui));
  assert.ok(
    buildCodeGraph([repo], relationships, ui).nodes.some(
      ({ id }) => id === `0:${a}`,
    ),
  );
});

test("Map and Cards share declared package identities, project endpoints and distinct project links", () => {
  const scans = [
    scan("app", {
      externalPackages: [dependency("4.1.1"), dependency("4.1.1")],
      relationships: [
        { repo: 1, kind: "Npm" },
        { repo: 1, kind: "Workspace" },
      ],
    }),
    scan("other", { externalPackages: [dependency("3.0.0")] }),
  ];
  const model = buildWorkspaceRelationships(scans, []);
  const compact = buildWorkspaceMap(model);
  assert.deepEqual(
    compact.filterNodes((_, { kind }) => kind === "package"),
    [mapSummaries.package],
  );
  assert.equal(
    compact.getNodeAttribute(mapSummaries.package, "label"),
    "Packages (2)",
  );
  assert.equal(edgeOf(compact, "0:", mapSummaries.package, "package").count, 1);
  const map = buildWorkspaceMap(model, "sigma");
  const cards = buildWorkspaceGraph(model);
  const packages = scopeWorkspaceGraph(cards, "package").nodes.filter(
    ({ kind }) => kind === "package",
  );
  assert.equal(packages.length, 2);
  for (const node of packages) {
    const source = node.subtitle === "4.1.1" ? "0:" : "1:";
    assert.equal(map.getNodeAttribute(node.id, "detail"), node.detail);
    assert.ok(map.hasNode(source));
    assert.equal(edgeOf(map, source, node.id, "package").count, 1);
    assert.equal(
      cards.edges.find((edge) => edge.target === node.id).source,
      source,
    );
  }
  assert.deepEqual(
    cards.edges
      .filter(({ source, target }) => source === "0:" && target === "1:")
      .map(({ kind }) => kind),
    ["Npm", "Workspace"],
  );
  assert.ok(edgeOf(map, "0:", "1:", "Npm"));
  assert.ok(edgeOf(map, "0:", "1:", "Workspace"));
  const hidden = buildWorkspaceRelationships(scans, [], undefined, {
    hideExternal: true,
  });
  assert.equal(
    buildWorkspaceMap(hidden).filterNodes((_, { kind }) => kind === "package")
      .length,
    0,
  );
  assert.equal(
    scopeWorkspaceGraph(buildWorkspaceGraph(hidden), "package").nodes.length,
    0,
  );
  assert.equal(
    buildWorkspaceMap(
      buildWorkspaceRelationships(
        [scan("empty", { files: ["README.md"] })],
        [],
      ),
    ).order,
    0,
  );
});

test("API sites link through a shared contract even when the same files import one another", () => {
  const consumer = "frontend.ts";
  const provider = "server.ts";
  const repo = scan("app", {
    files: [consumer, provider],
    imports: [
      { file: consumer, line: 1, text: 'import { app } from "./server";' },
    ],
  });
  const apiRepo = { ...repo, stale: false };
  const site = (file, role, line) => ({
    repo: apiRepo,
    file,
    line,
    role,
    kind: "http",
    method: "GET",
    name: "/hello",
    text: "",
  });
  const contract = {
    id: "endpoint",
    kind: "http",
    method: "GET",
    name: "/hello",
    consumers: [site(consumer, "consumer", 2), site(consumer, "consumer", 3)],
    providers: [site(provider, "provider", 1)],
    status: "linked",
    crossRepo: false,
  };
  const model = buildWorkspaceRelationships([repo], [contract]);
  const compact = buildWorkspaceMap(model);
  assert.equal(
    edgeOf(compact, `0:${consumer}`, mapSummaries.api, "calls").count,
    2,
  );
  assert.equal(
    edgeOf(compact, mapSummaries.api, `0:${provider}`, "serves").count,
    1,
  );
  assert.equal(compact.hasNode("api:endpoint"), false);
  const map = buildWorkspaceMap(model, "get /hello");
  const cards = buildWorkspaceGraph(model);
  const id = "api:endpoint";
  const calls = edgeOf(map, `0:${consumer}`, id, "calls");
  assert.equal(calls.count, 2);
  assert.equal(calls.label, "Calls");
  assert.equal(edgeOf(map, id, `0:${provider}`, "serves").count, 1);
  assert.equal(
    edgeOf(map, `0:${consumer}`, `0:${provider}`, "import").count,
    1,
  );
  const cardCalls = cards.edges.find(
    ({ source, target, kind }) =>
      source === "0:" && target === id && kind === "calls",
  );
  assert.equal(cardCalls.description, calls.description);
  assert.equal(
    map.getNodeAttribute(id, "label"),
    cards.nodes.find((node) => node.id === id).label,
  );
});
