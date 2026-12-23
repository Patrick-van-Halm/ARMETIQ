export { uiImportEdges as codeImports } from "../../../src-tauri/src/graph-import-resolver.js";

type ImportHit = { file: string; line: number; text: string };

export type CodeRepoScan = {
  label: string;
  target: string;
  path: string;
  files: string[];
  imports: ImportHit[];
  relationships: { repo: number; kind: RelationshipKind }[];
  externalPackages: ExternalPackage[];
  truncated: boolean;
  error: string | null;
};

export type RelationshipKind =
  | "Submodule"
  | "Workspace"
  | "Npm"
  | "Cargo"
  | "Go"
  | "Python";

export type ExternalPackage = {
  ecosystem: Exclude<RelationshipKind, "Submodule" | "Workspace">;
  name: string;
  version: string | null;
  spec: string;
};
