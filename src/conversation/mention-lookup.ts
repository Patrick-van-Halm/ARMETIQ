import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { displayPath, remoteFolder } from "../display-path";
import { formatPathMention } from "./mention-editor";

export function targetAt(text: string, caret: number) {
  const before = text.slice(0, caret);
  const quoted = /(?:^|\s)([*_~]*)@"((?:[^"\\\r\n]|\\.)*)$/.exec(before);
  if (quoted) {
    const [, open = "", value = ""] = quoted;
    const tail = /^(?:[^"\\\r\n]|\\.)*"?/.exec(text.slice(caret))?.[0] ?? "";
    return {
      kind: "paths" as const,
      paths: true,
      open,
      start: caret - value.length - 2,
      end: caret + tail.length,
      query: value.replace(/\\(["\\])/g, "$1"),
    };
  }
  // Emphasis markers may open before the mention, as in `**@file**`.
  const match = /(?:^|\s)([*_~]*)(@[^\s@"`]*|\/[\w:-]*|#[^\s#]*)$/.exec(before);
  const open = match?.[1] ?? "";
  const token = match?.[2];
  if (!token) return null;
  const kind =
    token[0] === "@" ? "paths" : token[0] === "#" ? "sessions" : "skills";
  const paths = kind === "paths";
  const after = text.slice(caret);
  const tail =
    (paths ? /^[^\s@"`]*/ : kind === "sessions" ? /^[^\s#]*/ : /^[\w:-]*/).exec(
      after,
    )?.[0] ?? "";
  const start = caret - token.length;
  // Closing emphasis markers belong to the text around the mention, not to it.
  const word = open ? (token + tail).replace(/(.)[*_~]+$/, "$1") : token + tail;
  return {
    kind,
    paths,
    open,
    start,
    end: start + word.length,
    query: word.slice(1, caret - start),
  };
}

export type Choice = {
  label: string;
  value: string;
  detail?: string;
  /** A trailing pill, such as a session's workspace. */
  pill?: { label: string; title: string };
};

export function droppedMention(path: string, root?: string) {
  const remote = root ? remoteFolder(root) : null;
  if (remote?.kind === "ssh") return formatPathMention(path);
  const slash = (value: string) =>
    displayPath(value).replace(/\\/g, "/").replace(/\/$/, "");
  const target = remote ? path : slash(path);
  const workspace = remote?.path ?? (root ? slash(root) : undefined);
  const base = workspace === "/" ? workspace : `${workspace}/`;
  const inside =
    workspace !== undefined &&
    (remote
      ? target.startsWith(base)
      : target.toLowerCase().startsWith(base.toLowerCase()));
  return formatPathMention(inside ? target.slice(base.length) : target);
}

export function usePathMatches(
  sessionId: string,
  processId: string,
  query: string | undefined,
) {
  const key = `${sessionId}:${processId}:${query ?? ""}`;
  const [result, setResult] = useState<{
    key: string;
    choices: Choice[];
    error?: string;
  }>();
  useEffect(() => {
    if (query === undefined) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void invoke<{ paths: string[]; unavailable: string[] }>(
        "find_workspace_paths",
        {
          sessionId,
          processId,
          query,
        },
      ).then(
        ({ paths, unavailable }) => {
          if (!current) return;
          setResult({
            key,
            choices: paths.map((path) => ({
              label: path,
              value: formatPathMention(path),
            })),
            ...(unavailable.length > 0 && {
              error: `Could not search ${unavailable.join(", ")}.`,
            }),
          });
        },
        () => {
          if (current)
            setResult({
              key,
              choices: [],
              error: "Could not search for files or folders.",
            });
        },
      );
    }, 100);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [sessionId, processId, query, key]);
  return query !== undefined && result?.key === key ? result : undefined;
}
