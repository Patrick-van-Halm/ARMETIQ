// Snapshot fallback: recognize declarations on the edited line, not inferred body spans.
const id = "(?<name>[A-Za-z_][A-Za-z0-9_]{0,119})";
const leading = (pattern) => new RegExp(`^\\s*${pattern}`);
const keyword = (words, prefix = "") => leading(`${prefix}(?:${words})\\s+${id}\\b`);
const visibility = "(?:(?:public|private|protected|internal|open|final|abstract|static|override|sealed|partial|export|async|unsafe|const|extern|inline)\\s+)*";
const types = keyword("class|interface|enum|struct|union|record|namespace|trait|object|protocol|extension|contract|library|typedef", visibility);
const typedFunction = leading(`${visibility}(?:(?:[A-Za-z_]\\w*(?:::[A-Za-z_]\\w*)?)(?:<[^<>;{}]{1,120}>)?[\\s*&]+){1,4}${id}\\s*\\([^;{}]{0,250}\\)\\s*(?:const\\s*)?(?:\\{|=>)`);
const fun = keyword("fun|func|fn|function|def", visibility);
const bashFunction = leading(`(?:function\\s+${id}(?:\\s*\\(\\))?\\s*\\{|${id.replace("name", "shell")}\\s*\\(\\)\\s*\\{)`);
const patterns = {
  typescript: [keyword("function|class|interface|type|enum|namespace|const|let|var", "(?:(?:export|default|declare|async)\\s+)*")],
  python: [keyword("def|class", "(?:async\\s+)?")],
  go: [leading(`func\\s+(?:\\([^()]{1,120}\\)\\s+)?${id}\\s*(?:\\(|\\[)`), keyword("type|const|var")],
  rust: [keyword("fn|struct|enum|trait|mod|const|static|type|union", "(?:pub(?:\\([^)]{1,100}\\))?\\s+)?(?:(?:async|unsafe|const)\\s+)*")],
  cpp: [types, typedFunction], hlsl: [types, typedFunction], csharp: [types, typedFunction], java: [types, typedFunction],
  kotlin: [types, fun], swift: [types, fun], scala: [types, fun], dart: [types, typedFunction], groovy: [types, fun, typedFunction],
  solidity: [types, fun], haxe: [types, fun], php: [types, fun], qml: [fun], gdscript: [keyword("class_name|class|func|signal", "(?:static\\s+)?")],
  ruby: [keyword("def|class|module")], crystal: [keyword("def|class|module|struct|enum|macro|lib")],
  elixir: [keyword("defmodule|defprotocol|defimpl|defp|defmacro|defmacrop|def")],
  erlang: [leading(`${id}\\s*\\([^)]{0,180}\\)\\s*(?:when [^-]{1,120})?->`)],
  lua: [keyword("function", "(?:local\\s+)?")], luau: [keyword("function|type", "(?:local\\s+|export\\s+)?")],
  bash: [bashFunction], powershell: [keyword("function|filter|class|enum")], perl: [keyword("sub|package")],
  julia: [keyword("function|struct|module|baremodule|macro|abstract type|primitive type", "(?:mutable\\s+)?")],
  fortran: [new RegExp(`^\\s*(?:(?:pure|recursive|elemental)\\s+)*(?:subroutine|function|module|program)\\s+${id}\\b`, "i")],
  ada: [new RegExp(`^\\s*(?:package(?: body)?|procedure|function|task|protected)\\s+${id}\\b`, "i")],
  pascal: [new RegExp(`^\\s*(?:procedure|function|unit|program|constructor|destructor)\\s+${id}\\b`, "i")],
  systemverilog: [keyword("module|interface|package|class|program")], zig: [keyword("fn|const|var", "(?:(?:pub|export|extern|inline)\\s+)*")],
  clojure: [leading(`\\((?:defn-?|defmacro|defprotocol|defrecord|defmulti|def|ns)\\s+${id}\\b`)],
  fsharp: [keyword("type|module|namespace|let", "(?:private\\s+)?")], ocaml: [keyword("let(?: rec)?|module|type|class|val")],
  elm: [keyword("module|type alias|type|port")], haskell: [keyword("module|data|newtype|type|class")], gleam: [keyword("fn|type|const", "(?:pub\\s+)?")],
  lean4: [keyword("def|abbrev|theorem|lemma|structure|inductive|class", "(?:(?:private|protected|noncomputable|unsafe)\\s+)*")],
  bsl: [new RegExp(`^\\s*(?:procedure|function|процедура|функция)\\s+${id}\\b`, "i")], nextflow: [keyword("process|workflow|def")],
  r: [leading(`${id}\\s*<-[ \\t]*function\\s*\\(`)], rego: [leading(`${id}\\s*(?:\\([^)]{0,160}\\))?\\s+if\\s*\\{`)],
};

// Hide common multiline string/comment bodies. For syntax we do not parse (macros,
// heredocs, multiline declarations, regex literals...), the result remains a hint.
const marker = /"""|'''|\/\*|\*\//g;
const tripleQuotes = new Set(["python", "julia", "groovy", "kotlin", "scala", "java", "dart", "swift", "elixir", "lean4"]);
const blockComments = new Set(["typescript", "go", "rust", "cpp", "hlsl", "csharp", "java", "kotlin", "swift", "scala", "dart", "groovy", "solidity", "haxe", "php", "qml", "zig", "systemverilog", "rego", "nextflow"]);

export function snapshotDeclarations(language, text, touched) {
  const matchers = patterns[language];
  if (!Array.isArray(matchers)) return undefined;
  const rows = [];
  let multiline;
  let partial = false;
  for (const [index, raw] of text.split(/\r\n|\n|\r/).entries()) {
    const line = index + 1;
    if (!multiline && touched(line, line) && raw.length <= 1_000) {
      for (const matcher of matchers) {
        const matched = matcher.exec(raw);
        const name = matched?.groups.name ?? matched?.groups.shell;
        if (name) { rows.push({ name, line, basis: "declaration-line hint" }); break; }
      }
      if (rows.length >= 2_000) { partial = true; break; }
    }
    for (const [token] of raw.matchAll(marker)) {
      if (multiline === token) multiline = undefined;
      else if (!multiline && token === "/*" && blockComments.has(language)) multiline = "*/";
      else if (!multiline && token.length === 3 && tripleQuotes.has(language)) multiline = token;
    }
  }
  return { rows, partial };
}
