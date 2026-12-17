import {
  buildCodeGraph,
  type CodeNode,
  type CodeRepoScan,
} from "./code-graph-model";
import { CARD_WIDTH, COLUMN_WIDTH, ROW_HEIGHT } from "./graph-paths";
import type { WorkspaceGraph } from "./workspace-graph-model";
import type { WorkspaceRelationships } from "./workspace-relationships";

type CodeEdge = WorkspaceGraph["edges"][number];
type Bounds = { left: number; top: number; right: number; bottom: number };

const MIN_CHIP_WIDTH = 84;
const CHIP_HEIGHT = 28;
const STUB_INSET = 16;
const STUB_SPACING = 36;
const PROJECT_CENTER_Y = 28;

export function buildProjectFocusGraph(
  overview: WorkspaceGraph,
  scans: CodeRepoScan[],
  model: WorkspaceRelationships,
  focusPath: string,
  bounds: Bounds,
): {
  nodes: CodeNode[];
  edges: CodeEdge[];
  breadcrumbs: { id: string; label: string }[];
} {
  const projectId = focusPath.slice(0, focusPath.indexOf(":") + 1);
  const project = overview.nodes.find((node) => node.id === projectId);
  const detail = buildCodeGraph(scans, model, focusPath);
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
  const edges: CodeEdge[] = [...detail.edges];
  // Cards without imports still hang off the project card, so none float on their own.
  const linked = new Set(
    edges.flatMap(({ source, target }) => [source, target]),
  );
  for (const node of detail.nodes) {
    if (linked.has(node.id)) continue;
    edges.push({
      id: `contains:${node.id}`,
      source: projectId,
      target: node.id,
      label: "",
      description: `${project.label} contains ${node.label}`,
      kind: "contains",
    });
  }
  const peers = new Map(overview.nodes.map((node) => [node.id, node]));
  const width = bounds.right - bounds.left;
  const insetX = Math.min(STUB_INSET, width / 4);
  const chipWidth = Math.min(
    CARD_WIDTH,
    Math.max(MIN_CHIP_WIDTH, (width - CARD_WIDTH) / 2 - insetX - 10),
  );
  for (const direction of ["incoming", "outgoing"] as const) {
    const incoming = direction === "incoming";
    const groups = new Map<
      string,
      {
        descriptions: string[];
        items: NonNullable<CodeNode["boundary"]>["peers"];
      }
    >();
    for (const edge of overview.edges) {
      if ((incoming ? edge.target : edge.source) !== projectId) continue;
      const peer = incoming ? edge.source : edge.target;
      if (peer === projectId) continue;
      const node = peers.get(peer);
      const kind = node?.kind;
      const group =
        kind === "api" ? "API" : kind === "repository" ? "project" : kind;
      if (
        !node ||
        (group !== "API" && group !== "project" && group !== "package")
      )
        continue;
      const entry = groups.get(group) ?? { descriptions: [], items: [] };
      entry.descriptions.push(edge.description);
      if (!entry.items.some(({ id }) => id === node.id))
        entry.items.push({ id: node.id, label: node.label, kind: node.kind });
      groups.set(group, entry);
    }

    if (!groups.size) continue;
    const x = incoming
      ? bounds.left + insetX
      : bounds.right - insetX - chipWidth;
    const height = bounds.bottom - bounds.top;
    const insetY = Math.max(
      0,
      Math.min(STUB_INSET, (height - groups.size * (CHIP_HEIGHT + 3)) / 2),
    );
    const top = bounds.top + insetY;
    const bottom = Math.max(top, bounds.bottom - insetY - CHIP_HEIGHT);
    const gaps = Math.max(1, groups.size - 1);
    const spacing = Math.min(STUB_SPACING, (bottom - top) / gaps);
    const span = (groups.size - 1) * spacing;
    const center =
      project.row * ROW_HEIGHT + PROJECT_CENTER_Y - CHIP_HEIGHT / 2;
    let y = Math.max(top, Math.min(center - span / 2, bottom - span));
    for (const [group, { descriptions, items }] of groups) {
      const id = `boundary:${projectId}${direction}:${group}`;
      const count = items.length;
      items.sort((a, b) => a.label.localeCompare(b.label));
      const label = `${count} ${group}${count === 1 ? "" : "s"} ${direction}`;
      nodes.push({
        id,
        kind: "boundary",
        label,
        detail: [label, ...descriptions].join("\n"),
        fileCount: 0,
        boundary: { direction, width: chipWidth, peers: items },
        column: x / COLUMN_WIDTH,
        row: y / ROW_HEIGHT,
      });
      edges.push({
        id: `${id}:edge`,
        source: incoming ? id : projectId,
        target: incoming ? projectId : id,
        // The chip shows this label; repeating it on the line adds clutter.
        label: "",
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
