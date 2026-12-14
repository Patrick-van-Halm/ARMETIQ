import { readFileStorage, writeFileStorage } from "./file-storage";

export type FileLocation = { start: number; end: number; column?: number };
export type LineRange = FileLocation & { anchor: number };
export type FilePosition = {
  top?: number;
  left?: number;
  from?: number;
  to?: number;
  selection?: LineRange | null;
};

const key = (root: string, path: string) =>
  `armetiq:file-position:${JSON.stringify([root, path])}`;

export function readPosition(root: string, path: string) {
  return readFileStorage<FilePosition>(key(root, path), {});
}

export function writePosition(root: string, path: string, value: FilePosition) {
  const name = key(root, path);
  void writeFileStorage(name, { ...readPosition(root, path), ...value });
}

export function lineOffsets(text: string, location: FileLocation) {
  const lines = text.split("\n");
  const index = Math.min(lines.length, Math.max(1, location.start)) - 1;
  const end = Math.min(lines.length, Math.max(index + 1, location.end));
  let start = 0;
  for (let i = 0; i < index; i++) start += (lines[i]?.length ?? 0) + 1;
  const column =
    location.column === undefined
      ? 0
      : Math.min(lines[index]?.length ?? 0, Math.max(0, location.column - 1));
  let to = start + column;
  if (location.column === undefined || end > index + 1) {
    to = start;
    for (let i = index; i < end; i++) to += (lines[i]?.length ?? 0) + 1;
    to--;
  }
  return { from: start + column, to, start: index + 1, end };
}
