import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { getAgentDir, truncateHead } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { redactTranscriptText } from "./transcript-redaction.js";

const run = promisify(execFile);
const outputBytes = 4096;
const switches = new Set([
  "-i", "--ignore-case", "-s", "--case-sensitive", "-S", "--smart-case",
  "-F", "--fixed-strings", "-v", "--invert-match", "-w", "--word-regexp", "-x", "--line-regexp",
  "-l", "--files-with-matches", "--files-without-match", "-c", "--count", "--count-matches", "--include-zero",
  "-o", "--only-matching", "--column", "-b", "--byte-offset", "-U", "--multiline", "--multiline-dotall",
  "-P", "--pcre2", "--hidden", "--no-hidden", "--no-ignore", "--no-ignore-vcs", "--no-ignore-parent",
  "--no-ignore-global", "--no-ignore-dot", "--no-ignore-exclude", "--no-require-git", "-L", "--follow",
  "--crlf", "--glob-case-insensitive", "-u", "-uu", "--unrestricted",
]);
const values = new Set([
  "--glob", "--iglob", "--type", "--type-not", "--regexp", "--replace", "--encoding", "--engine",
  "--before-context", "--after-context", "--context", "--max-depth", "--max-filesize", "--max-count", "--sort",
]);

// Flags models pass out of habit: line numbers and file names are always on, and a short or
// space-separated value flag becomes the --flag=value form.
const noOps = new Set(["-n", "--line-number", "-H", "--with-filename", "--no-heading"]);
const shortValues = { "-A": "--after-context", "-B": "--before-context", "-C": "--context", "-m": "--max-count", "-g": "--glob", "-t": "--type", "-T": "--type-not" };
export function normalizeOptions(options) {
  const out = [];
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    if (noOps.has(option)) continue;
    const short = /^(-[ABCmgtT])=?(.*)$/.exec(option);
    const next = options[i + 1];
    if (short && (short[2] || next !== undefined)) out.push(`${shortValues[short[1]]}=${short[2] || options[++i]}`);
    else if (values.has(option) && next !== undefined && !next.startsWith("-")) out.push(`${option}=${options[++i]}`);
    else out.push(option);
  }
  return out;
}

export const ripgrepOptions = Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 1024 }), {
  maxItems: 16,
  description: "Optional rg flags, one per item. Use --flag=value for values. Examples: -S, -w, -v, -l, -c, -o, -U, -P, --no-hidden, --no-ignore, --glob=!*.test.ts, --type=ts, --before-context=2. Rows remain capped by limit.",
}));

function supported(option) {
  const equals = option.indexOf("=");
  return !option.includes("\0") && (switches.has(option) || (equals > 0 && values.has(option.slice(0, equals))));
}

function result(text, isError = false) {
  return { content: [{ type: "text", text }], details: {}, ...(isError && { isError }) };
}

function formatRows(stdout, limit, bufferExceeded = false) {
  const clipped = truncateHead(stdout.replace(/\r?\n$/, ""), { maxBytes: outputBytes, maxLines: limit });
  if (!clipped.truncated && !bufferExceeded) return result(clipped.content || "No matches found");
  return result(`${clipped.content}\n[Output clipped at ${limit} rows or 4 KiB. Narrow the path or pattern.]`);
}

// The normal grep limit counts matches, not context rows. NUL separates the path,
// line number and content without confusing colons or hyphens in paths with row markers.
function formatMatchRows(stdout, input, cwd, root, bufferExceeded) {
  const lines = [];
  let matches = 0;
  let lastFile;
  let trailingContextEnd = 0;
  let limitReached = false;
  for (const row of stdout.split(/\r?\n/)) {
    const parsed = /^([^\0]+)(\0\0?)(\d+)\2(.*)$/s.exec(row);
    if (!parsed) continue;
    const [, file, separator, number, line] = parsed;
    const path = rebase(file, cwd, root);
    const isMatch = separator.length === 1;
    if (matches >= input.limit) {
      limitReached ||= isMatch;
      if (path === lastFile && Number(number) <= trailingContextEnd) lines.push(`${path}-${number}- ${line}`);
    } else if (isMatch) {
      lines.push(`${path}:${number}: ${line}`);
      matches++;
      lastFile = path;
      trailingContextEnd = Number(number) + (input.context ?? 0);
    } else {
      lines.push(`${path}-${number}- ${line}`);
    }
  }
  const clipped = truncateHead(lines.join("\n"), { maxBytes: outputBytes, maxLines: Number.MAX_SAFE_INTEGER });
  const notices = [
    ...(limitReached ? [`${input.limit} matches limit reached. Use a higher limit or refine the pattern.`] : []),
    ...(clipped.truncated || bufferExceeded ? ["Output clipped at 4 KiB. Narrow the path or pattern."] : []),
  ];
  const text = matches ? clipped.content : bufferExceeded ? "No match could be displayed before clipping." : "No matches found";
  return result([text, ...notices.map((notice) => `[${notice}]`)].join("\n"));
}

// Workspace-relative form of a path, as grep results show it.
export const workspacePath = (cwd, path) => relative(cwd, path).split(sep).join("/");

// Ripgrep runs inside the scope; rebase its ./ paths so read can open them from the workspace.
function rebase(stdout, cwd, root) {
  const prefix = workspacePath(cwd, root);
  return prefix && stdout ? stdout.replace(/^\.[\\/]/gm, () => `${prefix}/`) : stdout;
}

// Ripgrep reports path errors as `rg: <path>: ... (os error N)`. Do not retry parse/flag errors.
export function isRipgrepReadError(stderr) {
  return typeof stderr === "string" && /^rg: [^\r\n]+ \(os error \d+\)(?:\r?\n|$)/.test(stderr);
}

export async function searchWithRipgrep(original, cwd, signal, exclusions = [], find = false) {
  const fallback = !original.options?.length;
  const input = { ...original, options: normalizeOptions(original.options ?? []) };
  const invalid = input.options.find((option) => !supported(option));
  if (invalid !== undefined) return result(`Unsupported ripgrep option: ${invalid.split("=", 1)[0]}. Use --flag=value for values.`, true);

  const executable = process.platform === "win32" ? "rg.exe" : "rg";
  const searchDirs = [join(getAgentDir(), "bin"), ...(process.env.PATH ?? "").split(delimiter)];
  const binary = searchDirs.filter(isAbsolute).map((dir) => join(dir, executable)).find(existsSync);
  if (!binary) return result("Ripgrep not found. Install rg or retry without options.", true);

  const scope = input.path.replace(/^@/, "");
  // Pi expands these spellings before searching. Do not recover against a different path.
  if (fallback && (/^(?:~(?:$|[\\/])|file:\/\/)|[\u00A0\u2000-\u200A\u202F\u205F\u3000]/.test(scope) ||
    (process.platform === "win32" && /^\/(?:mnt\/|cygdrive\/)?[a-z](?:\/|$)/i.test(scope)))) {
    return result("Cannot retry this search scope as written. Use its absolute path.", true);
  }
  const path = resolve(cwd, scope);
  const args = ["--no-config", "--color=never", "--with-filename", "--line-number", "--no-heading", "--hidden",
    "--max-columns=500", "--max-columns-preview"];
  if (input.literal) args.push("--fixed-strings");
  if (input.ignoreCase) args.push("--ignore-case");
  if (input.glob) args.push(`--glob=${input.glob.replace(/^(!?)(?:\.\/)+/, "$1")}`);
  if (input.context) args.push(`--context=${input.context}`);
  if (fallback) args.push("--field-match-separator=\\x00", "--field-context-separator=\\x00\\x00", "--no-context-separator");
  args.push(...input.options, `--regexp=${input.pattern}`);
  const filters = exclusions.map((glob) => `--glob=${glob}`);
  const command = find
    ? ["--no-config", "--files", "--hidden", "--sort=path", `--iglob=${input.pattern}`, ...filters]
    : [...args, ...filters];

  let root;
  const format = (stdout, bufferExceeded = false) => {
    if (find) return stdout.trim() ? formatRows(stdout, input.limit, bufferExceeded) : result("No files found");
    return fallback ? formatMatchRows(stdout, input, cwd, root, bufferExceeded)
      : formatRows(rebase(stdout, cwd, root), input.limit, bufferExceeded);
  };
  try {
    const directory = (await stat(path)).isDirectory();
    const target = directory ? "." : `./${basename(path)}`;
    root = directory ? path : dirname(path);
    const { stdout } = await run(binary, [...command, "--", target], {
      cwd: root,
      windowsHide: true,
      signal,
      timeout: 15_000,
      maxBuffer: outputBytes,
    });
    return format(stdout);
  } catch (error) {
    if (signal?.aborted) return result("Search cancelled.", true);
    if (error.code === 1) return format(error.stdout);
    const bufferExceeded = error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
    if (error.code === "ENOENT" && error.path === path) return result(`Search path not found: ${input.path}`, true);
    if (error.killed && !bufferExceeded) return result("Search timed out. Narrow the path or pattern.", true);
    const diagnostic = error.stderr ? redactTranscriptText(error.stderr.trim()).slice(0, 600) : "";
    const partial = (error.code === 2 || bufferExceeded) && isRipgrepReadError(error.stderr);
    if (error.stdout?.trim() && (partial || bufferExceeded)) {
      const rows = format(error.stdout, bufferExceeded);
      if (!partial) return rows;
      const text = rows.content[0].text;
      if (!bufferExceeded && text === "No matches found") return result(diagnostic, true);
      return result(`${text}\n[Partial search: some paths could not be read. Check access or narrow the path.]\n${diagnostic}`);
    }
    return result(diagnostic || error.message, true);
  }
}
