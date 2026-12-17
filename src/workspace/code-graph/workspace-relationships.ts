import { displayPath } from "../../display-path";
import type { Contract, Site } from "../api-map/api-map-model";
import { ecosystemNames, packageUrl } from "./code-dependency-graph";
import {
  type CodeRepoScan,
  codeImports,
  type ExternalPackage,
  type RelationshipKind,
} from "./code-graph-imports";
import type { CodeNode } from "./code-graph-model";

export type RelationshipNode = Omit<CodeNode, "column" | "row">;
export type LinkKind =
  | RelationshipKind
  | "import"
  | "type-import"
  | "package"
  | "calls"
  | "serves";
export type RelationshipLink = {
  id: string;
  source: string;
  target: string;
  kind: LinkKind;
  count: number;
  label: string;
  description: string;
};

type Relation = Pick<RelationshipLink, "source" | "target" | "kind"> & {
  label?: string;
  detail?: string;
};

export type WorkspaceRelationships = {
  nodes: RelationshipNode[];
  links: Relation[];
  files: ReadonlySet<string>;
};

const projectLabels: Record<RelationshipKind, [string, string]> = {
  Submodule: ["Submodule", "Git submodule"],
  Workspace: ["Workspace", "npm workspace"],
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

export function projectOf(id: string) {
  return /^\d+:/.exec(id)?.[0];
}

export function isImport(kind: LinkKind) {
  return kind === "import" || kind === "type-import";
}

const repoKey = ({ target, path }: Pick<CodeRepoScan, "target" | "path">) =>
  JSON.stringify([target, path]);

function siteLocation({ repo, file, line, origin }: Site) {
  const root = displayPath(repo.path).replace(/[\\/]+$/, "");
  return `${repo.label} (${repo.target}${repo.stale ? ", last known" : ""}) — ${root}/${file}:${line}${origin ? ` (calls ${origin})` : ""}`;
}

function contractSites(sites: Site[]) {
  return sites.length
    ? `\n${sites.map((site) => `- ${siteLocation(site)}`).join("\n")}`
    : " none found";
}

export function readWorkspaceFiles(scans: CodeRepoScan[]) {
  const files = new Set<string>();
  const imports: Relation[] = [];
  scans.forEach((scan, index) => {
    const paths = new Set(scan.files);
    for (const path of paths) files.add(`${index}:${path}`);
    for (const item of codeImports(scan, paths)) {
      imports.push({
        source: `${index}:${item.source}`,
        target: `${index}:${item.target}`,
        kind: item.typeOnly ? "type-import" : "import",
      });
    }
  });
  return { files, imports };
}

function appendPackages(
  scans: CodeRepoScan[],
  projectNames: string[],
  nodes: RelationshipNode[],
  links: Relation[],
) {
  const groups = new Map<
    string,
    { item: ExternalPackage; declarations: Map<number, Set<string>> }
  >();
  scans.forEach(({ externalPackages }, index) => {
    for (const item of externalPackages) {
      const { ecosystem, name, version, spec } = item;
      const id = `package:${JSON.stringify([ecosystem, name, version, version === null ? spec : null])}`;
      const group = groups.get(id) ?? {
        item,
        declarations: new Map<number, Set<string>>(),
      };
      const specs = group.declarations.get(index) ?? new Set<string>();
      specs.add(spec);
      group.declarations.set(index, specs);
      groups.set(id, group);
    }
  });
  for (const [id, { item, declarations }] of groups) {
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
    const uses = [...declarations].map(([index, specs]) => {
      const declaration = `${projectNames[index]} — Declared: ${[...specs].join(", ")}`;
      links.push({
        source: `${index}:`,
        target: id,
        kind: "package",
        label: ecosystem,
        detail: [...info, declaration].join("\n"),
      });
      return `- ${declaration}`;
    });
    nodes.push({
      id,
      label: item.name,
      kind: "package",
      fileCount: 0,
      subtitle,
      packageUrl: url,
      detail: [...info, "Declared by:", ...uses].join("\n"),
    });
  }
}

export function buildWorkspaceRelationships(
  scans: CodeRepoScan[],
  contracts: Contract[],
  source = readWorkspaceFiles(scans),
  { hideExternal = false, apiIncomplete = false } = {},
): WorkspaceRelationships {
  const projectNames = scans.map(
    (scan) => `${scan.label} (${scan.target}: ${displayPath(scan.path)})`,
  );
  const nodes: RelationshipNode[] = scans.map((scan, index) => ({
    id: `${index}:`,
    label: scan.label,
    kind: "repository",
    fileCount: scan.files.length,
    subtitle: scan.target,
    detail: [
      `Project: ${projectNames[index]}`,
      `Scanned files: ${scan.files.length}`,
      scan.truncated && "Scan was truncated.",
      scan.error && `Scan error: ${scan.error}`,
    ]
      .filter(Boolean)
      .join("\n"),
  }));
  const links: Relation[] = [...source.imports];
  const projectByRepo = new Map(
    scans.map((scan, index) => [repoKey(scan), `${index}:`]),
  );
  scans.forEach(({ relationships }, index) => {
    const seen = new Set<string>();
    for (const { repo, kind } of relationships) {
      const key = `${repo}:${kind}`;
      if (!scans[repo] || repo === index || seen.has(key)) continue;
      seen.add(key);
      const [label, detail] = projectLabels[kind];
      links.push({
        source: `${index}:`,
        target: `${repo}:`,
        kind,
        label,
        detail: `${projectNames[index]} → ${projectNames[repo]}: ${detail}`,
      });
    }
  });
  if (!hideExternal) appendPackages(scans, projectNames, nodes, links);
  for (const contract of contracts) {
    const id = `api:${contract.id}`;
    const label = `${contract.method} ${contract.name}`.trim();
    const title = `${contract.kind === "http" ? "HTTP" : "Tauri"} API`;
    const status = `${statusLabels[contract.status]}${apiIncomplete ? " · Partial" : ""}`;
    nodes.push({
      id,
      label,
      kind: "api",
      fileCount: 0,
      subtitle: `${title} · ${status}`,
      detail: [
        `${title}: ${label}`,
        `Status: ${status}`,
        `Providers:${contractSites(contract.providers)}`,
        `Consumers:${contractSites(contract.consumers)}`,
      ].join("\n"),
    });
    for (const [kind, sites] of [
      ["calls", contract.consumers],
      ["serves", contract.providers],
    ] as const) {
      for (const site of sites) {
        const project = projectByRepo.get(repoKey(site.repo));
        if (!project) continue;
        const file = `${project}${site.file}`;
        links.push({
          source: kind === "calls" ? file : id,
          target: kind === "calls" ? id : file,
          kind,
          label: kind === "calls" ? "Calls" : "Serves",
          detail: `${title}: ${label} — ${status}\n${siteLocation(site)}`,
        });
      }
    }
  }
  return { nodes, links, files: source.files };
}

/** Project only the endpoint IDs. Direction, relationship kind and multiplicity stay intact. */
export function aggregateRelationships(
  links: Iterable<Relation>,
  endpoint: (id: string) => string | undefined,
) {
  const grouped = new Map<
    string,
    { link: RelationshipLink; details: Set<string> }
  >();
  for (const item of links) {
    const source = endpoint(item.source);
    const target = endpoint(item.target);
    if (!source || !target || source === target) continue;
    const id = JSON.stringify([source, target, item.kind]);
    let entry = grouped.get(id);
    if (!entry) {
      entry = {
        link: {
          id,
          source,
          target,
          kind: item.kind,
          count: 0,
          label: item.label ?? "",
          description: "",
        },
        details: new Set(),
      };
      grouped.set(id, entry);
    }
    entry.link.count++;
    if (item.detail) entry.details.add(item.detail);
  }
  return [...grouped.values()].map(({ link, details }) => {
    if (isImport(link.kind)) {
      const noun = link.kind === "type-import" ? "type import" : "import";
      link.label = `${link.count} ${noun}${link.count === 1 ? "" : "s"}`;
    }
    link.description = [link.label, ...details].join("\n");
    return link;
  });
}
