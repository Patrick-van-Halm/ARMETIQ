import { useEffect } from "react";
import type { FileLocation } from "./file-position";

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

export type StackFileMember = {
  label: string;
  root: string;
  environment: string;
};

function normalizePath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(
      /^\/\/(?:\?\/UNC\/)?(?:wsl\.localhost|wsl\$)\/([^/]+)/i,
      (_, distro: string) => `//wsl.localhost/${distro.toLowerCase()}`,
    )
    .replace(/^\/\/\?\/(?=[a-z]:)/i, "")
    .replace(/^\/\/\?\/UNC\//i, "//");
}

/** The Windows path and, for WSL and SSH, the Linux path used on that machine. */
function linkBases(root: string): string[] {
  const base = normalizePath(root).replace(/\/+$/, "");
  const remote = /^\/\/(?:wsl\.localhost|\?\/armetiq-ssh)\/[^/]+(\/.*)?$/i.exec(
    base,
  );
  return remote ? [base, remote[1] ?? ""] : [base];
}

function relativeTo(path: string, base: string): string | null {
  if (path.startsWith("//") && !base.startsWith("//")) return null;
  const windows = /^[a-z]:|^\/\/(?!wsl\.localhost\/|\?\/)/i.test(base);
  const inside = windows
    ? path.toLowerCase().startsWith(`${base.toLowerCase()}/`)
    : path.startsWith(`${base}/`);
  return inside ? path.slice(base.length + 1) : null;
}

/** Maps a file link to a path relative to the workspace root, or null when it is outside. */
export function toWorkspacePath(
  href: string,
  root: string,
  members?: readonly StackFileMember[],
): string | null {
  // Strip URL fragments and line/column suffixes before decoding filename characters.
  let path = href.replace(/#.*$/, "").replace(/(:\d+){1,2}$/, "");
  if (/^file:/i.test(href)) {
    try {
      const url = new URL(path);
      path = `${url.host ? `//${url.host}` : ""}${url.pathname}`
        .split("/")
        .map((segment) => decodeURIComponent(segment))
        .join("/");
    } catch {
      return null;
    }
  } else {
    try {
      path = path.split("/").map(decodeURIComponent).join("/");
    } catch {
      // Keep the raw href when it is not valid percent-encoding.
    }
  }
  path = normalizePath(path);
  if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
  if (/^([a-z]:)?\//i.test(path)) {
    const absolute = path;
    const roots = members ?? [{ label: "", root }];
    const matches = roots.flatMap((member) => {
      const relative = linkBases(member.root)
        .map((base) => relativeTo(absolute, base))
        .find((found) => found !== null);
      return relative
        ? [member.label ? `${member.label}/${relative}` : relative]
        : [];
    });
    const [match] = matches;
    if (matches.length !== 1 || !match) return null;
    path = match;
  }
  path = path.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  return path && !path.split("/").includes("..") ? path : null;
}

/** Reads a literal line fragment or an editor-style :line:column suffix. */
export function fileLinkLocation(href: string): FileLocation | undefined {
  const [path = "", fragment = ""] = href.split("#", 2);
  const hash = /^L(\d+)(?:-L?(\d+))?$/i.exec(fragment);
  const suffix = /:(\d+)(?::(\d+))?$/.exec(path);
  const start = Number(hash?.[1] ?? suffix?.[1]);
  if (!Number.isSafeInteger(start) || start < 1) return undefined;
  const end = Number(hash?.[2] ?? start);
  const column = hash ? undefined : Number(suffix?.[2]);
  return {
    start,
    end: Number.isSafeInteger(end) && end >= start ? end : start,
    ...(column && Number.isSafeInteger(column) ? { column } : {}),
  };
}

/** Opens a file link from an agent reply; returns an error message when it cannot. */
export function openFileLink(href: string): string | null {
  return handler ? handler(href) : "Open a workspace to view its files.";
}

/** Routes file links to the Files pane of the open workspace. */
export function useFileLinks(
  root: string | undefined,
  open: (path: string, location?: FileLocation) => void,
  members?: readonly StackFileMember[],
) {
  useEffect(() => {
    if (!root) return;
    const handle: Handler = (href) => {
      const path = toWorkspacePath(href, root, members);
      if (!path)
        return members
          ? "This path must identify a file in exactly one stack repository."
          : "Only files inside this workspace can be opened.";
      open(path, fileLinkLocation(href));
      return null;
    };
    handler = handle;
    return () => {
      if (handler === handle) handler = null;
    };
  }, [root, open, members]);
}
