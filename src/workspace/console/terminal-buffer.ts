import type { IBuffer, Terminal } from "@xterm/xterm";

type Cell = { row: number; col: number; width: number };

function startOfLine(buffer: IBuffer, row: number) {
  while (row > 0 && buffer.getLine(row)?.isWrapped) row--;
  return row;
}

/** Maps text back to xterm cells, including wide glyphs and wrapped lines. */
export function readBufferLine(buffer: IBuffer, row: number) {
  const first = startOfLine(buffer, row);
  let text = "";
  const cells: Cell[] = [];
  row = first;
  do {
    const line = buffer.getLine(row);
    if (!line) break;
    for (let col = 0; col < line.length; col++) {
      const cell = line.getCell(col);
      if (!cell?.getWidth()) continue;
      const chars = cell.getChars() || " ";
      text += chars;
      for (let index = 0; index < chars.length; index++) {
        cells.push({ row, col, width: cell.getWidth() });
      }
    }
    row++;
  } while (buffer.getLine(row)?.isWrapped);
  return { text: text.trimEnd(), cells, first, next: row };
}

export function findInTerminal(
  terminal: Terminal,
  query: string,
  backwards: boolean,
  repeat: boolean,
) {
  if (!query) {
    terminal.clearSelection();
    return false;
  }
  const buffer = terminal.buffer.active;
  const selection = repeat ? terminal.getSelectionPosition()?.start : undefined;
  const origin = selection?.y ?? buffer.viewportY;
  const first = startOfLine(buffer, origin);
  const pattern = new RegExp(
    query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "giu",
  );
  let row = first;
  let wrap = false;
  while (buffer.length > 0) {
    const line = readBufferLine(buffer, row);
    const matches = Array.from(line.text.matchAll(pattern));
    if (backwards) matches.reverse();
    for (const match of matches) {
      const start = line.cells[match.index];
      const end = line.cells[match.index + match[0].length - 1];
      if (!start || !end) continue;
      if (
        line.first === first &&
        selection &&
        !wrap &&
        (start.row === selection.y
          ? backwards
            ? start.col >= selection.x
            : start.col <= selection.x
          : backwards
            ? start.row > selection.y
            : start.row < selection.y)
      )
        continue;
      terminal.select(
        start.col,
        start.row,
        (end.row - start.row) * terminal.cols + end.col + end.width - start.col,
      );
      if (
        start.row < buffer.viewportY ||
        end.row >= buffer.viewportY + terminal.rows
      )
        terminal.scrollToLine(start.row);
      return true;
    }
    if (wrap && line.first === first) break;
    row = backwards ? line.first - 1 : line.next;
    if (row < 0 || row >= buffer.length) {
      wrap = true;
      row = backwards ? buffer.length - 1 : 0;
    }
  }
  terminal.clearSelection();
  return false;
}
