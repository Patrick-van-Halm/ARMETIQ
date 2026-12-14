import { displayPath } from "../../display-path";
import {
  type CodeRepoScan,
  codeImports,
  type RelationshipKind,
} from "./code-graph-imports";
import type { GraphContextItem } from "./graph-context";

export type { CodeRepoScan } from "./code-graph-imports";

export type CodeNode = GraphContextItem & {
  kind: "folder" | "file" | "package" | "repository" | "api" | "boundary";
  fileCount: number;
  subtitle?: string;
  packageUrl?: string;
  /** Set on boundary nodes: the items this project links to beyond the view. */
  boundary?: {
    direction: "incoming" | "outgoing";
    width: number;
    peers: { id: string; label: string; kind: CodeNode["kind"] }[];
  };
  column: number;
  row: number;
};

export type CodeEdge = {
  id: string;
  source: string;
  target: string;
  label: string;
  description: string;
};
type DraftEdge = { source: string; target: string; count: number };
type Breadcrumb = { id: string; label: string };
type DraftNode = {
  id: string;
  repo: CodeRepoScan;
  label: string;
  path: string;
  kind: CodeNode["kind"];
  files: string[];
  imports: Map<string, number>;
  importers: Map<string, number>;
  internal: number;
};

const DETAIL_LIMIT = 8;
const MAX_ROWS = 12;

function name(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

function increment(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function dependencyDetail(label: string, counts: Map<string, number>) {
  if (!counts.size) return null;
  const entries = [...counts].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const list = entries
    .slice(0, DETAIL_LIMIT)
    .map(([path, count]) => `${path} (${count})`);
  if (entries.length > DETAIL_LIMIT)
    list.push(`+${entries.length - DETAIL_LIMIT} more`);
  return `${label}: ${list.join(", ")}`;
}

function describe(node: DraftNode) {
  const paths = node.files.slice(0, DETAIL_LIMIT);
  if (node.files.length > DETAIL_LIMIT)
    paths.push(`+${node.files.length - DETAIL_LIMIT} more`);
  return [
    `Repository: ${node.repo.label} (${node.repo.target}: ${displayPath(node.repo.path)})`,
    `${node.kind === "folder" ? "Folder" : "File"}: ${node.path || "."}`,
    node.kind === "folder"
      ? `Files (${node.files.length}): ${paths.join(", ")}`
      : null,
    node.internal ? `Imports within this folder: ${node.internal}` : null,
    dependencyDetail("Imports", node.imports),
    dependencyDetail("Imported by", node.importers),
  ]
    .filter(Boolean)
    .join("\n");
}

function layout(nodes: DraftNode[], edges: CodeEdge[]) {
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, number>();
  for (const { source, target } of edges) {
    const targets = outgoing.get(source);
    if (targets) targets.push(target);
    else outgoing.set(source, [target]);
    increment(incoming, target);
  }
  const ranks = new Map<string, number>();
  const visited = new Set<string>();
  const queue = nodes.filter(({ id }) => !incoming.has(id)).map(({ id }) => id);
  const drain = () => {
    for (const id of queue) {
      visited.add(id);
      for (const target of outgoing.get(id) ?? []) {
        if (visited.has(target)) continue;
        ranks.set(
          target,
          Math.max(ranks.get(target) ?? 0, (ranks.get(id) ?? 0) + 1),
        );
        const count = (incoming.get(target) ?? 1) - 1;
        incoming.set(target, count);
        if (!count) queue.push(target);
      }
    }
    queue.length = 0;
  };
  drain();
  // Break cycles at the first unplaced node so cyclic workspaces still have a layout.
  for (const { id } of nodes) {
    if (!visited.has(id)) {
      queue.push(id);
      drain();
    }
  }
  const layers = new Map<number, DraftNode[]>();
  for (const node of nodes) {
    const rank = ranks.get(node.id) ?? 0;
    const layer = layers.get(rank);
    if (layer) layer.push(node);
    else layers.set(rank, [node]);
  }
  // Columns are about 2.5 times wider than rows, so this keeps the graph wider than tall.
  const rows = Math.min(
    MAX_ROWS,
    Math.max(4, Math.ceil(Math.sqrt(nodes.length * 1.3))),
  );
  let column = 0;
  return [...layers.keys()]
    .sort((a, b) => a - b)
    .flatMap((rank) => {
      const layer = layers.get(rank) ?? [];
      const result = layer.map(
        (node, index): CodeNode => ({
          id: node.id,
          label: node.label,
          kind: node.kind,
          fileCount: node.files.length,
          detail: describe(node),
          column: column + Math.floor(index / rows),
          row: index % rows,
        }),
      );
      column += Math.ceil(layer.length / rows);
      return result;
    });
}

const relationshipLabels: Record<RelationshipKind, [string, string]> = {
  Submodule: ["Git", "Git submodule"],
  Workspace: ["npm", "npm workspace"],
  Npm: ["npm", "npm dependency"],
  Cargo: ["Cargo", "Cargo dependency"],
  Go: ["Go", "Go module dependency"],
  Python: ["Python", "Python dependency"],
};

function repositoryLinks(scans: CodeRepoScan[], nodes: Map<string, DraftNode>) {
  const links: CodeEdge[] = [];
  scans.forEach(({ relationships }, index) => {
    const source = `${index}:`;
    const from = nodes.get(source);
    if (!from) return;
    const labels = new Map<number, RelationshipKind[]>();
    for (const { repo, kind } of relationships) {
      const kinds = labels.get(repo);
      if (kinds) kinds.push(kind);
      else labels.set(repo, [kind]);
    }
    for (const [repo, kinds] of labels) {
      const target = `${repo}:`;
      const to = nodes.get(target);
      if (!to) continue;
      const labels = [
        ...new Set(kinds.map((kind) => relationshipLabels[kind][0])),
      ];
      const description = kinds.map((kind) => relationshipLabels[kind][1]);
      links.push({
        id: JSON.stringify([source, target]),
        source,
        target,
        label:
          labels.length <= 1 || labels.join(" + ").length <= 9
            ? labels.join(" + ")
            : `${labels.length} links`,
        description: `${from.label} → ${to.label}: ${description.join(", ")}`,
      });
    }
  });
  return links;
}

function importLinks(edges: Map<string, DraftEdge>): CodeEdge[] {
  return [...edges].map(([id, { source, target, count }]) => ({
    id,
    source,
    target,
    label: String(count),
    description: `${count} ${count === 1 ? "import" : "imports"}`,
  }));
}

/** Use the root ("") or a folder node's id as focusPath. */
export function buildCodeGraph(scans: CodeRepoScan[], focusPath: string) {
  const match = /^(\d+):(.*)$/s.exec(focusPath);
  const repoIndex = match ? Number(match[1]) : -1;
  const folder = match?.[2] ?? "";
  const repo = scans[repoIndex];
  const atWorkspaceRoot = !repo && scans.length > 1;
  const breadcrumbs: Breadcrumb[] = [
    {
      id: "",
      label:
        scans.length === 1 ? (scans[0]?.label ?? "Workspace") : "Workspace",
    },
  ];
  if (repo && scans.length > 1)
    breadcrumbs.push({ id: `${repoIndex}:`, label: repo.label });
  if (repo && folder) {
    let path = "";
    for (const part of folder.split("/")) {
      path = path ? `${path}/${part}` : part;
      breadcrumbs.push({ id: `${repoIndex}:${path}`, label: part });
    }
  }
  const nodes = new Map<string, DraftNode>();
  const edges = new Map<string, DraftEdge>();
  scans.forEach((scan, index) => {
    if (repo && index !== repoIndex) return;
    const files = new Set(scan.files);
    const owners = new Map<string, DraftNode>();
    for (const file of files) {
      const prefix = folder ? `${folder}/` : "";
      if (!file.startsWith(prefix)) continue;
      const relative = file.slice(prefix.length);
      const firstSlash = relative.indexOf("/");
      const path = atWorkspaceRoot
        ? ""
        : prefix + (firstSlash < 0 ? relative : relative.slice(0, firstSlash));
      const id = `${index}:${path}`;
      let node = nodes.get(id);
      if (!node) {
        node = {
          id,
          repo: scan,
          label: path ? name(path) : scan.label,
          path,
          kind: atWorkspaceRoot || firstSlash >= 0 ? "folder" : "file",
          files: [],
          imports: new Map(),
          importers: new Map(),
          internal: 0,
        };
        nodes.set(id, node);
      }
      node.files.push(file);
      owners.set(file, node);
    }
    if (!owners.size) return;
    for (const { source, target } of codeImports(scan, files)) {
      const from = owners.get(source);
      const to = owners.get(target);
      if (from && from === to) {
        from.internal++;
        continue;
      }
      if (from) increment(from.imports, target);
      if (to) increment(to.importers, source);
      if (!from || !to) continue;
      const id = JSON.stringify([from.id, to.id]);
      const edge = edges.get(id);
      if (edge) edge.count++;
      else edges.set(id, { source: from.id, target: to.id, count: 1 });
    }
  });
  const links = atWorkspaceRoot
    ? repositoryLinks(scans, nodes)
    : importLinks(edges);
  return {
    breadcrumbs,
    nodes: layout(
      [...nodes.values()].sort((a, b) => a.label.localeCompare(b.label)),
      links,
    ),
    edges: links,
  };
}
