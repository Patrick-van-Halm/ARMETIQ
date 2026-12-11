import { all, createLowlight } from "lowlight";
import type { ReactNode } from "react";

// All ~190 highlight.js grammars; the Files pane is lazy-loaded, so this stays off the startup path.
const lowlight = createLowlight(all);

// Highlighting very large files would block the UI; show them as plain text.
const MAX_CHARS = 200_000;

// Extensions whose grammar isn't reachable through a highlight.js alias.
const EXTRA: Record<string, string> = {
  htm: "xml",
  vue: "xml",
  svelte: "xml",
  psm1: "powershell",
  psd1: "powershell",
  tf: "ini",
  hcl: "ini",
};

// Files recognized by name rather than extension.
const NAMES: Record<string, string> = {
  makefile: "makefile",
  gnumakefile: "makefile",
  dockerfile: "dockerfile",
  containerfile: "dockerfile",
  "cmakelists.txt": "cmake",
  gemfile: "ruby",
  rakefile: "ruby",
};

const COMMENT = "text-muted-foreground italic";
const KEYWORD = "text-[oklch(0.76_0.13_300)]";
const STRING = "text-[oklch(0.8_0.13_145)]";
const NUMBER = "text-[oklch(0.8_0.12_60)]";
const TITLE = "text-[oklch(0.8_0.11_230)]";
const TYPE = "text-[oklch(0.84_0.12_90)]";
const ATTR = "text-[oklch(0.82_0.09_20)]";
const TAG = "text-primary";

/** Text colors for highlight.js token scopes on the app's dark theme. */
const COLORS: Record<string, string> = {
  comment: COMMENT,
  quote: COMMENT,
  meta: "text-muted-foreground",
  keyword: KEYWORD,
  "selector-tag": KEYWORD,
  built_in: KEYWORD,
  doctag: KEYWORD,
  string: STRING,
  regexp: STRING,
  addition: STRING,
  number: NUMBER,
  literal: NUMBER,
  symbol: NUMBER,
  bullet: NUMBER,
  title: TITLE,
  section: TITLE,
  type: TYPE,
  attr: ATTR,
  attribute: ATTR,
  variable: ATTR,
  "template-variable": ATTR,
  property: ATTR,
  params: ATTR,
  name: TAG,
  tag: TAG,
  "selector-id": TAG,
  "selector-class": TAG,
  link: TAG,
  deletion: "text-destructive",
  emphasis: "italic",
  strong: "font-semibold",
};

/** The highlight.js language for `path`, or undefined to show plain text. */
function languageFor(path: string) {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  const named = NAMES[name] ?? NAMES[name.split(".")[0] ?? ""];
  if (named) return named;
  const ext = name.includes(".") ? (name.split(".").pop() ?? "") : "";
  const language = EXTRA[ext] ?? ext;
  return language && lowlight.registered(language) ? language : undefined;
}

/** Tailwind classes for a token's highlight.js classes, e.g. `hljs-title class_`. */
function colorOf(className: unknown) {
  if (!Array.isArray(className)) return undefined;
  if (className.includes("class_")) return TYPE;
  const scope = className.find(
    (name): name is string =>
      typeof name === "string" && name.startsWith("hljs-"),
  );
  return scope && COLORS[scope.slice("hljs-".length)];
}

type Node = {
  type: string;
  value?: string;
  properties?: { className?: unknown };
  children?: Node[];
};

function render(nodes: Node[]): ReactNode[] {
  return nodes.map((node, index) => {
    if (node.type === "text") return node.value;
    if (node.type !== "element") return null;
    return (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: the token list is static for a given text.
        key={index}
        className={colorOf(node.properties?.className)}
      >
        {render(node.children ?? [])}
      </span>
    );
  });
}

/** `text` as highlighted spans when `path` is a known code file. */
export function highlightCode(path: string, text: string): ReactNode {
  const language = languageFor(path);
  if (!language || text.length > MAX_CHARS) return text;
  return render(lowlight.highlight(language, text).children);
}
