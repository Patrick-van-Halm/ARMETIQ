type LocalImport = { name?: string; mode?: string; column: number; kind: string; reason: string };
type ImportHit = { file: string; line: number; text: string; local?: LocalImport[] };
type ImportObservation = { source: string; target?: string; line: number; column: number; kind: string; typeOnly: boolean; reason: string };

export function resolveImportHits(
  files: Set<string>,
  hits: ImportHit[],
  options?: { label?: string; fileOnly?: boolean; nativeSparse?: boolean },
): ImportObservation[];

export function uiImportEdges(
  scan: { label: string; imports: ImportHit[] },
  files: Set<string>,
): { source: string; target: string; typeOnly?: true }[];
