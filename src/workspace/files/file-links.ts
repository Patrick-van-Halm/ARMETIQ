import { useEffect } from "react";

/** Opens a file link and returns an error message when it cannot. */
type Handler = (href: string) => string | null;

let handler: Handler | null = null;

const scheme = /^([a-z][a-z0-9+.-]*):/i;

/** True for hrefs that point at a local file rather than a web page. */
export function isFileHref(href: string | undefined): href is string {
  if (!href || href.startsWith("#")) return false;
  const name = scheme.exec(href)?.[1];
  // A one-letter "scheme" is a Windows drive such as C:.
  return !name || name.length === 1 || name.toLowerCase() === "file";
}

/** The root as written in links: Windows roots as-is, WSL and SSH roots as their Linux path. */
function linkBases(root: string): string[] {
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const linux =
    /^\/\/(\?\/UNC\/)?(wsl\.localhost|wsl\$)\/[^/]+(\/.*)?$/i.exec(base)?.[3] ??
    /^\/\/\?\/armetiq-ssh\/[^/]+(\/.*)?$/.exec(base)?.[1];
  return linux === undefined ? [base] : [base, linux];
}

function relativeTo(path: string, base: string): string | null {
  const inside = /^[a-z]:/i.test(base)
    ? path.toLowerCase().startsWith(`${base.toLowerCase()}/`)
    : path.startsWith(`${base}/`);
  return inside ? path.slice(base.length + 1) : null;
}

/** Maps a file link to a path relative to the workspace root, or null when it is outside. */
function toWorkspacePath(href: string, root: string): string | null {
  let path = href;
  try {
    path = decodeURI(path);
  } catch {
    // Keep the raw href when it is not valid percent-encoding.
  }
  path = path
    .replace(/^file:\/\/(localhost)?/i, "")
    .replace(/\\/g, "/")
    .replace(/#.*$/, "")
    // Line and column suffixes such as file.ts:12:3.
    .replace(/(:\d+){1,2}$/, "");
  if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
  if (/^([a-z]:)?\//i.test(path)) {
    const absolute = path;
    const relative = linkBases(root)
      .map((base) => relativeTo(absolute, base))
      .find((found) => found !== null);
    if (relative == null) return null;
    path = relative;
  }
  path = path.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  return path && !path.split("/").includes("..") ? path : null;
}

/** Opens a file link from an agent reply; returns an error message when it cannot. */
export function openFileLink(href: string): string | null {
  return handler ? handler(href) : "Open a workspace to view its files.";
}

/** Routes file links to the Files pane of the open workspace. */
export function useFileLinks(
  root: string | undefined,
  open: (path: string) => void,
) {
  useEffect(() => {
    if (!root) return;
    const handle: Handler = (href) => {
      const path = toWorkspacePath(href, root);
      if (!path) return "Only files inside this workspace can be opened.";
      open(path);
      return null;
    };
    handler = handle;
    return () => {
      if (handler === handle) handler = null;
    };
  }, [root, open]);
}
