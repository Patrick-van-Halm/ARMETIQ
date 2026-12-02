import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { getAgentDir, truncateHead } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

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

// Workspace-relative form of a path, as grep results show it.
export const workspacePath = (cwd, path) => relative(cwd, path).split(sep).join("/");

// Ripgrep runs inside the scope; rebase its ./ paths so read can open them from the workspace.
function rebase(stdout, cwd, root) {
  const prefix = workspacePath(cwd, root);
  return prefix && stdout ? stdout.replace(/^\.[\\/]/gm, () => `${prefix}/`) : stdout;
}

export async function searchWithRipgrep(original, cwd, signal) {
  const input = { ...original, options: normalizeOptions(original.options) };
  const invalid = input.options.find((option) => !supported(option));
  if (invalid !== undefined) return result(`Unsupported ripgrep option: ${invalid.split("=", 1)[0]}. Use --flag=value for values.`, true);

  const executable = process.platform === "win32" ? "rg.exe" : "rg";
  const searchDirs = [join(getAgentDir(), "bin"), ...(process.env.PATH ?? "").split(delimiter)];
  const binary = searchDirs.filter(isAbsolute).map((dir) => join(dir, executable)).find(existsSync);
  if (!binary) return result("Ripgrep not found. Install rg or retry without options.", true);

  const path = resolve(cwd, input.path.replace(/^@/, ""));
  const args = ["--no-config", "--color=never", "--with-filename", "--line-number", "--no-heading", "--hidden",
    "--max-columns=500", "--max-columns-preview"];
  if (input.literal) args.push("--fixed-strings");
  if (input.ignoreCase) args.push("--ignore-case");
  if (input.glob) args.push(`--glob=${input.glob}`);
  if (input.context) args.push(`--context=${input.context}`);
  args.push(...input.options, `--regexp=${input.pattern}`);

  let root;
  try {
    const directory = (await stat(path)).isDirectory();
    const target = directory ? "." : `./${basename(path)}`;
    root = directory ? path : dirname(path);
    const { stdout } = await run(binary, [...args, "--", target], {
      cwd: root,
      windowsHide: true,
      signal,
      timeout: 15_000,
      maxBuffer: outputBytes,
    });
    return formatRows(rebase(stdout, cwd, root), input.limit);
  } catch (error) {
    if (error.code === 1) return formatRows(rebase(error.stdout, cwd, root), input.limit);
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && error.stdout) {
      return formatRows(rebase(error.stdout, cwd, root), input.limit, true);
    }
    if (error.code === "ENOENT" && error.path === path) return result(`Search path not found: ${input.path}`, true);
    if (signal?.aborted) return result("Search cancelled.", true);
    if (error.killed) return result("Search timed out. Narrow the path or pattern.", true);
    return result(error.stderr?.trim().slice(0, 600) || error.message, true);
  }
}
