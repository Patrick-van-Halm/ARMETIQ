import type { CodeEdge, CodeNode } from "./code-graph-model";
import {
  aggregateRelationships,
  isImport,
  projectOf,
  type RelationshipNode,
  type WorkspaceRelationships,
} from "./workspace-relationships";

export type WorkspaceGraph = {
  nodes: CodeNode[];
  edges: CodeEdge[];
  projectIds: string[];
};

export const graphScopes = [
  { id: "repository", label: "Projects" },
  { id: "package", label: "Packages" },
  { id: "api", label: "APIs" },
  { id: "all", label: "All" },
] as const;

export type GraphScope = (typeof graphScopes)[number]["id"];

export function scopeWorkspaceGraph(graph: WorkspaceGraph, scope: GraphScope) {
  if (scope === "all") return graph;
  const scoped = graph.nodes.filter(({ kind }) => kind === scope);
  const visible = new Set(scoped.map(({ id }) => id));
  const rowOffset = scope === "api" ? (scoped[0]?.row ?? 0) : 0;
  const projects = new Set(graph.projectIds);
  const linked = new Set<string>();
  for (const { source, target } of graph.edges) {
    if (visible.has(source) && projects.has(target)) linked.add(target);
    if (visible.has(target) && projects.has(source)) linked.add(source);
  }
  for (const id of linked) visible.add(id);
  return {
    nodes: graph.nodes
      .filter(({ id }) => visible.has(id))
      .map((node) =>
        node.kind === "api" ? { ...node, row: node.row - rowOffset } : node,
      ),
    edges: graph.edges.filter(
      ({ source, target }) => visible.has(source) && visible.has(target),
    ),
  };
}

function grid(
  nodes: RelationshipNode[],
  column: number,
  row: number,
): CodeNode[] {
  // Spread large lanes across columns rather than making users scroll down a list.
  const rows = Math.min(12, Math.ceil(Math.sqrt(nodes.length * 2.5)));
  return nodes.map((node, index) => ({
    ...node,
    column: column + Math.floor(index / rows),
    row: row + (index % rows),
  }));
}

/** Cards summarize file-level API endpoints at their declaring project. */
export function buildWorkspaceGraph(
  model: WorkspaceRelationships,
): WorkspaceGraph {
  const overviewNodes = model.nodes;
  const projects = overviewNodes.filter(({ kind }) => kind === "repository");
  const projectIds = projects.map(({ id }) => id);
  const projectNodes = grid(projects, 0, 0);
  const detailColumn = projectNodes.reduce(
    (next, node) => Math.max(next, node.column + 1),
    0,
  );
  const packageNodes = grid(
    overviewNodes
      .filter(({ kind }) => kind === "package")
      .sort(
        (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
      ),
    detailColumn,
    0,
  );
  const apiRow = packageNodes.reduce(
    (next, node) => Math.max(next, node.row + 2),
    0,
  );
  const edges = aggregateRelationships(
    model.links.filter(({ kind }) => !isImport(kind)),
    (id) => projectOf(id) ?? id,
  );
  return {
    nodes: [
      ...projectNodes,
      ...packageNodes,
      ...grid(
        overviewNodes.filter(({ kind }) => kind === "api"),
        detailColumn,
        apiRow,
      ),
    ],
    edges,
    projectIds,
  };
}
