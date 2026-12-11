import {
  buildCodeGraph,
  type CodeNode,
  type CodeRepoScan,
} from "./code-graph-model";
import type { WorkspaceGraph } from "./workspace-graph-model";

type CodeEdge = WorkspaceGraph["edges"][number];
type Bounds = { left: number; top: number; right: number; bottom: number };

const COLUMN_WIDTH = 216;
const ROW_HEIGHT = 84;
const STUB_SIZE = 4;
const STUB_INSET = 16;
const STUB_SPACING = 32;
const PROJECT_CENTER_Y = 28;

export function buildProjectFocusGraph(
  overview: WorkspaceGraph,
  scans: CodeRepoScan[],
  focusPath: string,
  bounds: Bounds,
): {
  nodes: CodeNode[];
  edges: CodeEdge[];
  breadcrumbs: { id: string; label: string }[];
} {
  const projectId = focusPath.slice(0, focusPath.indexOf(":") + 1);
  const project = overview.nodes.find((node) => node.id === projectId);
  const detail = buildCodeGraph(scans, focusPath);
  if (!project)
    return { nodes: [], edges: [], breadcrumbs: detail.breadcrumbs };

  // Keep the overview card fixed. Reserve its row, then center the file grid below it.
  const lastColumn = detail.nodes.reduce(
    (max, node) => Math.max(max, node.column),
    0,
  );
  const nodes = [
    project,
    ...detail.nodes.map((node) => ({
      ...node,
      column: project.column + node.column - lastColumn / 2,
      row: project.row + node.row + 1,
    })),
  ];
  const edges = [...detail.edges];
  const kinds = new Map(overview.nodes.map(({ id, kind }) => [id, kind]));
  const insetX = Math.min(STUB_INSET, (bounds.right - bounds.left) / 4);
  const insetY = Math.min(STUB_INSET, (bounds.bottom - bounds.top) / 4);
  const top = bounds.top + insetY;
  const bottom = Math.max(top, bounds.bottom - insetY - STUB_SIZE);
  for (const direction of ["incoming", "outgoing"] as const) {
    const incoming = direction === "incoming";
    const groups = new Map<string, string[]>();
    for (const edge of overview.edges) {
      if ((incoming ? edge.target : edge.source) !== projectId) continue;
      const peer = incoming ? edge.source : edge.target;
      if (peer === projectId) continue;
      const kind = kinds.get(peer);
      const group =
        kind === "api" ? "API" : kind === "repository" ? "project" : kind;
      if (group !== "API" && group !== "project" && group !== "package")
        continue;
      const descriptions = groups.get(group);
      if (descriptions) descriptions.push(edge.description);
      else groups.set(group, [edge.description]);
    }

    if (!groups.size) continue;
    const x = incoming
      ? bounds.left + insetX
      : bounds.right - insetX - STUB_SIZE;
    const gaps = Math.max(1, groups.size - 1);
    const spacing = Math.min(STUB_SPACING, (bottom - top) / gaps);
    const span = (groups.size - 1) * spacing;
    const center = project.row * ROW_HEIGHT + PROJECT_CENTER_Y - STUB_SIZE / 2;
    let y = Math.max(top, Math.min(center - span / 2, bottom - span));
    for (const [group, descriptions] of groups) {
      const id = `boundary:${projectId}${direction}:${group}`;
      const count = descriptions.length;
      const label = `${count} ${group}${count === 1 ? "" : "s"} ${direction}`;
      nodes.push({
        id,
        kind: "boundary",
        label,
        detail: [label, ...descriptions].join("\n"),
        fileCount: 0,
        column: x / COLUMN_WIDTH,
        row: y / ROW_HEIGHT,
      });
      edges.push({
        id: `${id}:edge`,
        source: incoming ? id : projectId,
        target: incoming ? projectId : id,
        label,
        description: `${project.label}: ${label}`,
      });
      y += spacing;
    }
  }
  const breadcrumbs = detail.breadcrumbs.some(({ id }) => id === projectId)
    ? detail.breadcrumbs
    : [{ id: projectId, label: project.label }, ...detail.breadcrumbs.slice(1)];
  return { nodes, edges, breadcrumbs };
}
