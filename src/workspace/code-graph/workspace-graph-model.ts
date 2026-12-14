import { displayPath } from "../../display-path";
import type { Contract, Site } from "../api-map/api-map-model";
import { ecosystemNames, packageUrl } from "./code-dependency-graph";
import type { ExternalPackage, RelationshipKind } from "./code-graph-imports";
import type { CodeEdge, CodeNode, CodeRepoScan } from "./code-graph-model";

type OverviewNode = Omit<CodeNode, "column" | "row">;
type Project = { id: string; scan: CodeRepoScan; name: string };
type PackageGroup = {
  item: ExternalPackage;
  declarations: Map<Project, Set<string>>;
};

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

const relationshipLabels: Record<RelationshipKind, [string, string]> = {
  Submodule: ["Git", "Git submodule"],
  Workspace: ["npm", "npm workspace"],
  Npm: ["npm", "npm dependency"],
  Cargo: ["Cargo", "Cargo dependency"],
  Go: ["Go", "Go module dependency"],
  Python: ["Python", "Python dependency"],
};

const statusLabels: Record<Contract["status"], string> = {
  linked: "Linked",
  ambiguous: "Multiple providers",
  "no-provider": "No provider found",
  "no-consumer": "No consumer found",
};

const projectKey = ({ target, path }: Pick<CodeRepoScan, "target" | "path">) =>
  JSON.stringify([target, path]);

function edge(
  source: string,
  target: string,
  label: string,
  description: string,
): CodeEdge {
  return {
    id: JSON.stringify([source, target]),
    source,
    target,
    label,
    description,
  };
}

function projectLinks(projects: Project[]): CodeEdge[] {
  // Manifest relationships still apply when a project has no scanned source files.
  return projects.flatMap((project) => {
    const links = new Map<Project, Set<RelationshipKind>>();
    for (const { repo, kind } of project.scan.relationships) {
      const target = projects[repo];
      if (!target || target === project) continue;
      const kinds = links.get(target) ?? new Set<RelationshipKind>();
      kinds.add(kind);
      links.set(target, kinds);
    }
    return [...links].map(([target, kinds]) => {
      const details = [...kinds].map((kind) => relationshipLabels[kind]);
      const labels = [...new Set(details.map(([label]) => label))];
      const label = labels.join(" + ");
      return edge(
        project.id,
        target.id,
        label.length > 9 ? `${labels.length} links` : label,
        `${project.name} → ${target.name}: ${details.map(([, detail]) => detail).join(", ")}`,
      );
    });
  });
}

function packageGroups(projects: Project[]) {
  const groups = new Map<string, PackageGroup>();
  for (const project of projects) {
    for (const item of project.scan.externalPackages) {
      const { ecosystem, name, version, spec } = item;
      const id = `package:${JSON.stringify([ecosystem, name, version, version === null ? spec : null])}`;
      const group = groups.get(id) ?? {
        item,
        declarations: new Map<Project, Set<string>>(),
      };
      const specs = group.declarations.get(project) ?? new Set<string>();
      specs.add(spec);
      group.declarations.set(project, specs);
      groups.set(id, group);
    }
  }
  return groups;
}

function siteLocation({ repo, file, line, origin }: Site) {
  const root = displayPath(repo.path).replace(/[\\/]+$/, "");
  return `${repo.label} (${repo.target}${repo.stale ? ", last known" : ""}) — ${root}/${file}:${line}${origin ? ` (calls ${origin})` : ""}`;
}

function contractSites(sites: Site[]) {
  return sites.length
    ? `\n${sites.map((site) => `- ${siteLocation(site)}`).join("\n")}`
    : " none found";
}

function apiLinks(
  contract: Contract,
  id: string,
  title: string,
  projectByRepo: Map<string, string>,
): CodeEdge[] {
  return (["consumer", "provider"] as const).flatMap((role) => {
    const byProject = new Map<string, Site[]>();
    const participants =
      role === "consumer" ? contract.consumers : contract.providers;
    for (const site of participants) {
      const project = projectByRepo.get(projectKey(site.repo));
      if (!project) continue;
      const sites = byProject.get(project) ?? [];
      sites.push(site);
      byProject.set(project, sites);
    }
    return [...byProject].map(([project, sites]) =>
      edge(
        role === "consumer" ? project : id,
        role === "consumer" ? id : project,
        role === "consumer" ? "Calls" : "Serves",
        `${title} — ${statusLabels[contract.status]}\n${role === "consumer" ? "Consumers" : "Providers"}:${contractSites(sites)}`,
      ),
    );
  });
}

function grid(nodes: OverviewNode[], column: number, row: number): CodeNode[] {
  // Spread large lanes across columns rather than making users scroll down a list.
  const rows = Math.min(12, Math.ceil(Math.sqrt(nodes.length * 2.5)));
  return nodes.map((node, index) => ({
    ...node,
    column: column + Math.floor(index / rows),
    row: row + (index % rows),
  }));
}

/** Builds the project overview without parsing or laying out source files. */
export function buildWorkspaceGraph(
  scans: CodeRepoScan[],
  contracts: Contract[],
  { hideExternal = false, apiIncomplete = false } = {},
): WorkspaceGraph {
  const projects = scans.map((scan, index) => ({
    id: `${index}:`,
    scan,
    name: `${scan.label} (${scan.target}: ${displayPath(scan.path)})`,
  }));
  const projectIds = projects.map(({ id }) => id);
  const projectByRepo = new Map(
    projects.map(({ id, scan }) => [projectKey(scan), id]),
  );
  const projectNodes = grid(
    projects.map(({ id, scan, name }) => ({
      id,
      label: scan.label,
      kind: "repository",
      fileCount: scan.files.length,
      subtitle: scan.target,
      detail: [
        `Project: ${name}`,
        `Scanned source files: ${scan.files.length}`,
        scan.truncated && "Scan was truncated.",
        scan.error && `Scan error: ${scan.error}`,
      ]
        .filter(Boolean)
        .join("\n"),
    })),
    0,
    0,
  );
  const edges = projectLinks(projects);

  const dependencies: OverviewNode[] = [];
  const packages = hideExternal
    ? new Map<string, PackageGroup>()
    : packageGroups(projects);
  for (const [id, { item, declarations }] of packages) {
    const url = packageUrl(item);
    const ecosystem = ecosystemNames[item.ecosystem];
    const subtitle = item.version ?? "Version not resolved";
    const info = [
      `External package: ${item.name} (${ecosystem})`,
      item.version === null
        ? "Exact version not known. Check the project's lockfile before using version-specific documentation."
        : `Version: ${item.version}`,
      `Package docs or registry: ${url}`,
    ];
    const uses = [...declarations].map(([project, specs]) => {
      const declaration = `${project.name} — Declared: ${[...specs].join(", ")}`;
      edges.push(
        edge(project.id, id, ecosystem, [...info, declaration].join("\n")),
      );
      return `- ${declaration}`;
    });
    dependencies.push({
      id,
      label: item.name,
      kind: "package",
      fileCount: 0,
      subtitle,
      packageUrl: url,
      detail: [...info, "Used by:", ...uses].join("\n"),
    });
  }
  dependencies.sort(
    (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
  );

  const apis = contracts.map((contract): OverviewNode => {
    const id = `api:${contract.id}`;
    const title = `${contract.method} ${contract.name}`.trim();
    const protocol = contract.kind === "http" ? "HTTP" : "Tauri";
    const status = `${statusLabels[contract.status]}${apiIncomplete ? " · Partial" : ""}`;
    for (const link of apiLinks(
      contract,
      id,
      `${protocol} ${title}`,
      projectByRepo,
    )) {
      edges.push(link);
    }
    return {
      id,
      label: title,
      kind: "api",
      fileCount: 0,
      subtitle: `${protocol} · ${status}`,
      detail: [
        `${protocol} API: ${title}`,
        `Status: ${status}`,
        `Providers:${contractSites(contract.providers)}`,
        `Consumers:${contractSites(contract.consumers)}`,
      ].join("\n"),
    };
  });

  const detailColumn = projectNodes.reduce(
    (next, node) => Math.max(next, node.column + 1),
    0,
  );
  const packageNodes = grid(dependencies, detailColumn, 0);
  const apiRow = packageNodes.reduce(
    (next, node) => Math.max(next, node.row + 2),
    0,
  );
  return {
    nodes: [
      ...projectNodes,
      ...packageNodes,
      ...grid(apis, detailColumn, apiRow),
    ],
    edges,
    projectIds,
  };
}
