import Graph from "graphology";
import {
  aggregateRelationships,
  type LinkKind,
  projectOf,
  type RelationshipNode,
  type WorkspaceRelationships,
} from "../workspace-relationships";
import { folderOwners } from "./map-territories";

type MapNodeKind = Exclude<RelationshipNode["kind"], "boundary">;

export type MapNodeAttributes = {
  kind: MapNodeKind;
  label: string;
  compactLabel: string;
  region?: { fill: string; outline: string };
  detail: string;
  searchText: string;
  color: string;
  size: number;
  x: number;
  y: number;
};

export type MapEdgeAttributes = {
  kind: LinkKind | "contains";
  label: string;
  description: string;
  count: number;
  color: string;
  size: number;
  weight: number;
};

export type WorkspaceMapGraph = Graph<MapNodeAttributes, MapEdgeAttributes>;

// Sigma needs RGB values. Keep a folder's color stable across searches and rescans.
const regions = [
  "248, 143, 193",
  "138, 197, 255",
  "166, 217, 91",
  "195, 146, 255",
  "255, 158, 73",
  "255, 113, 120",
  "47, 212, 193",
  "164, 151, 255",
  "221, 130, 244",
  "83, 218, 136",
  "251, 204, 67",
  "91, 157, 255",
];

function regionColor(path: string) {
  let hash = 0;
  for (const char of path)
    hash = (Math.imul(hash, 141) + char.charCodeAt(0)) >>> 0;
  const rgb = regions[hash % regions.length];
  return {
    color: `rgb(${rgb})`,
    region: { fill: `rgba(${rgb}, 0.16)`, outline: `rgba(${rgb}, 0.65)` },
  };
}

const NODE_COLORS = {
  folder: "#60a5fa",
  file: "#60a5fa",
  repository: "#38bdf8",
  package: "#cbd5e1",
  api: "#facc15",
} satisfies Record<MapNodeKind, string>;

const EDGE_COLORS = {
  import: "#60a5fac4",
  "type-import": "#2dd4bfbe",
  api: "#facc15b0",
  package: "#cbd5e17a",
  project: "#91a7c7a6",
  contains: "#91a7c755",
};

export const mapLegend = [
  { name: "Projects", color: NODE_COLORS.repository, kind: "repository" },
  {
    name: "Folders and files",
    color: `conic-gradient(${regions.map((rgb) => `rgb(${rgb})`).join(",")})`,
    kind: "folder",
  },
  { name: "External packages", color: NODE_COLORS.package, kind: "package" },
  { name: "APIs", color: NODE_COLORS.api, kind: "api" },
  { name: "Imports", color: EDGE_COLORS.import, edge: "import" },
  {
    name: "Type imports",
    color: EDGE_COLORS["type-import"],
    edge: "type-import",
  },
] as const;

function edgeColor(kind: MapEdgeAttributes["kind"]) {
  if (kind === "calls" || kind === "serves") return EDGE_COLORS.api;
  if (
    kind === "import" ||
    kind === "type-import" ||
    kind === "package" ||
    kind === "contains"
  )
    return EDGE_COLORS[kind];
  return EDGE_COLORS.project;
}

export const mapSummaries = {
  api: "summary:api",
  package: "summary:package",
} as const;

/** Overview groups fanout; searching reveals individual matching destinations. */
export function buildWorkspaceMap(model: WorkspaceRelationships, query = "") {
  const graph: WorkspaceMapGraph = new Graph({ type: "directed", multi: true });
  const { owners, folders } = folderOwners(model);
  const overview = new Map(model.nodes.map((node) => [node.id, node]));
  const grouped = addSummaryNodes(graph, model, query);
  const links = aggregateRelationships(
    model.links,
    (id) => grouped.get(id) ?? owners.get(id) ?? projectOf(id) ?? id,
  );
  const used = new Set(links.flatMap(({ source, target }) => [source, target]));
  for (const { project } of folders.values()) used.add(project);
  for (const node of model.nodes) {
    if (
      node.kind === "boundary" ||
      grouped.has(node.id) ||
      (node.kind === "repository" && !used.has(node.id))
    )
      continue;
    addMapNode(
      graph,
      node.id,
      node.kind,
      node.label,
      node.detail,
      0,
      node.subtitle,
    );
  }
  for (const [id, { project, path, kind, count, imports, types }] of folders) {
    const label = overview.get(project)?.label ?? project;
    const detail = [
      `Project: ${label}`,
      `${kind === "folder" ? "Folder" : "File"}: ${path}`,
      kind === "folder" && `Linked files: ${count}`,
      imports > 0 && `Imports within folder: ${imports}`,
      types > 0 && `Type imports within folder: ${types}`,
    ]
      .filter(Boolean)
      .join("\n");
    addMapNode(graph, id, kind, path, detail, count);
    graph.addDirectedEdgeWithKey(`contains:${id}`, project, id, {
      kind: "contains",
      label: "",
      description: `${label} contains ${path}`,
      count: 1,
      color: edgeColor("contains"),
      size: 0.55,
      weight: 0.05,
    });
  }
  for (const { id, source, target, kind, count, label, description } of links) {
    if (!graph.hasNode(source) || !graph.hasNode(target)) continue;
    graph.addDirectedEdgeWithKey(id, source, target, {
      kind,
      count,
      label:
        target === mapSummaries.package
          ? `${count} ${count === 1 ? "declaration" : "declarations"}`
          : label,
      description,
      color: edgeColor(kind),
      size: Math.min(5, 0.8 + Math.sqrt(count) * 0.55),
      weight:
        target === mapSummaries.package ? 1.5 : Math.min(6, Math.sqrt(count)),
    });
  }
  addFileNodes(graph, model, owners);
  seedPositions(graph);
  return graph;
}

// Sample the best-connected files without duplicating their folder's dependency edges.
function addFileNodes(
  graph: WorkspaceMapGraph,
  model: WorkspaceRelationships,
  owners: Map<string, string>,
) {
  const neighbors = new Map<string, Set<string>>();
  const candidates = new Map<string, string[]>();
  for (const [file, folder] of owners) {
    if (file === folder) continue;
    const files = candidates.get(folder) ?? [];
    files.push(file);
    candidates.set(folder, files);
    neighbors.set(file, new Set());
  }
  for (const { source, target } of model.links) {
    neighbors.get(source)?.add(target);
    neighbors.get(target)?.add(source);
  }
  const degree = (id: string) => neighbors.get(id)?.size ?? 0;
  for (const [folder, files] of candidates) {
    const parent = graph.getNodeAttributes(folder);
    const limit = Math.min(7, Math.ceil(Math.sqrt(files.length)));
    files.sort((a, b) => degree(b) - degree(a) || a.localeCompare(b));
    for (const file of files.slice(0, limit)) {
      const path = file.slice(file.indexOf(":") + 1);
      const name = path.slice(path.lastIndexOf("/") + 1);
      addMapNode(
        graph,
        file,
        "file",
        name,
        `Project: ${graph.getNodeAttribute(projectOf(folder) ?? folder, "label")}\nFile: ${path}\nConnected items: ${degree(file)}`,
        1,
      );
      graph.mergeNodeAttributes(file, {
        color: parent.color,
        size: Math.min(5, 2.8 + Math.sqrt(degree(file)) * 0.3),
      });
      graph.addDirectedEdgeWithKey(`contains:${file}`, folder, file, {
        kind: "contains",
        label: "",
        description: `${parent.label} contains ${name}`,
        count: 1,
        color: parent.color,
        size: 1,
        weight: 23,
      });
    }
  }
}

function addSummaryNodes(
  graph: WorkspaceMapGraph,
  model: WorkspaceRelationships,
  query: string,
) {
  const grouped = new Map<string, string>();
  for (const [kind, id] of Object.entries(mapSummaries)) {
    let count = 0;
    for (const node of model.nodes) {
      if (
        node.kind !== kind ||
        (query && searchText(node.label, node.subtitle).includes(query))
      )
        continue;
      grouped.set(node.id, id);
      count++;
    }
    if (!count) continue;
    const groupKind = kind === "api" ? "api" : "package";
    const title = groupKind === "api" ? "APIs" : "Packages";
    addMapNode(
      graph,
      id,
      groupKind,
      `${title} (${count})`,
      `Open ${title} in Cards, or search for an individual item.`,
      0,
    );
  }
  return grouped;
}

function searchText(label: string, subtitle?: string) {
  return (subtitle ? `${label} ${subtitle}` : label).toLowerCase();
}

function addMapNode(
  graph: WorkspaceMapGraph,
  id: string,
  kind: MapNodeKind,
  label: string,
  detail: string,
  fileCount: number,
  subtitle?: string,
) {
  const size =
    id === mapSummaries.api || id === mapSummaries.package
      ? 9
      : kind === "repository"
        ? 13
        : kind === "folder"
          ? Math.min(14, 7 + Math.sqrt(fileCount) * 0.75)
          : kind === "package"
            ? 3.2
            : 5;
  graph.addNode(id, {
    kind,
    label,
    compactLabel:
      kind === "folder" && !label.endsWith("/src")
        ? label.slice(label.lastIndexOf("/") + 1)
        : label,
    detail,
    searchText: searchText(label, subtitle),
    ...(kind === "folder" ? regionColor(label) : { color: NODE_COLORS[kind] }),
    size,
    x: 0,
    y: 0,
  });
}

function seedPositions(graph: WorkspaceMapGraph) {
  let seed = 1;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  graph.forEachNode((id, { kind }) => {
    const center = kind === "package" ? 80 : kind === "api" ? -80 : 0;
    graph.mergeNodeAttributes(id, {
      x: center + (random() - 0.5) * 70,
      y: (random() - 0.5) * 100,
    });
  });
}
