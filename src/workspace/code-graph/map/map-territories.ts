import {
  isImport,
  projectOf,
  type WorkspaceRelationships,
} from "../workspace-relationships";

function folderAt(path: string, depth: number) {
  const parts = path.split("/");
  return parts.slice(0, Math.min(depth, parts.length - 1)).join("/");
}

/** Pick a readable level per project instead of grouping everything as `src`. */
function folderDepth(paths: readonly string[]) {
  for (let depth = 1; depth < 4; depth++) {
    const counts = new Map<string, number>();
    let largest = 0;
    for (const path of paths) {
      const folder = folderAt(path, depth);
      if (!folder) continue;
      const count = (counts.get(folder) ?? 0) + 1;
      counts.set(folder, count);
      largest = Math.max(largest, count);
    }
    if (largest <= paths.length * 0.6) return depth;
  }
  return 4;
}

/** Files with live relationships claim one folder each; root files open directly. */
export function folderOwners(model: WorkspaceRelationships) {
  const linked = new Map<string, Set<string>>();
  for (const { source, target } of model.links) {
    for (const id of [source, target]) {
      const project = projectOf(id);
      if (!project || !model.files.has(id)) continue;
      const paths = linked.get(project) ?? new Set<string>();
      paths.add(id.slice(project.length));
      linked.set(project, paths);
    }
  }
  const owners = new Map<string, string>();
  const folders = new Map<
    string,
    {
      project: string;
      path: string;
      kind: "file" | "folder";
      count: number;
      imports: number;
      types: number;
    }
  >();
  for (const [project, paths] of linked) {
    const depth = folderDepth([...paths]);
    for (const path of paths) {
      const folder = folderAt(path, depth);
      const id = `${project}${folder || path}`;
      const group = folders.get(id) ?? {
        project,
        path: folder || path,
        kind: folder ? "folder" : "file",
        count: 0,
        imports: 0,
        types: 0,
      };
      group.count++;
      folders.set(id, group);
      owners.set(`${project}${path}`, id);
    }
  }
  for (const { source, target, kind } of model.links) {
    const folder = owners.get(source);
    if (!folder || folder !== owners.get(target) || !isImport(kind)) continue;
    const group = folders.get(folder);
    if (!group) continue;
    if (kind === "type-import") group.types++;
    else group.imports++;
  }
  return { owners, folders };
}
