import type { Terminal } from "@xterm/xterm";
import { remoteFolder } from "@/display-path";
import { openFileLink } from "../files/file-links";
import { readBufferLine } from "./terminal-buffer";
import { devUrls, terminalFileLocations } from "./terminal-link-targets";

export function publishDevUrl(url: string) {
  window.dispatchEvent(new CustomEvent("armetiq:dev-url", { detail: url }));
}

function openDevUrl(url: string) {
  publishDevUrl(url);
  window.dispatchEvent(
    new CustomEvent("armetiq:open-dev-url", { detail: url }),
  );
}

function fileTarget(path: string, cwd: string) {
  if (/^(?:(?:[a-z]:)?[\\/]|file:\/\/)/i.test(path)) return path;
  const base = remoteFolder(cwd)?.path ?? cwd;
  return `${base.replace(/[\\/]+$/, "")}/${path.replace(/^(\.[\\/])+/, "")}`;
}

export function registerTerminalLinks(
  terminal: Terminal,
  cwd: string,
  report: (error: string) => void,
) {
  terminal.registerLinkProvider({
    provideLinks(rowNumber, callback) {
      const line = readBufferLine(terminal.buffer.active, rowNumber - 1);
      const urls = devUrls(line.text).map((link) => ({
        ...link,
        activate: () => openDevUrl(link.url),
      }));
      const files = terminalFileLocations(line.text).map((link) => ({
        ...link,
        activate: () => {
          const error = openFileLink(fileTarget(link.label, cwd));
          if (error) report(error);
        },
      }));
      callback(
        [...urls, ...files].flatMap(({ label, index, activate }) => {
          const start = line.cells[index];
          const end = line.cells[index + label.length - 1];
          if (
            !start ||
            !end ||
            rowNumber - 1 < start.row ||
            rowNumber - 1 > end.row
          )
            return [];
          return [
            {
              text: label,
              range: {
                start: { x: start.col + 1, y: start.row + 1 },
                end: { x: end.col + end.width, y: end.row + 1 },
              },
              activate,
            },
          ];
        }),
      );
    },
  });
}
