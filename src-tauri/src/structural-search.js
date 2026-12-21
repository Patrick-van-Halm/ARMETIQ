import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { checkWorkspacePath, excludedWorkspaceGlobs, SymbolLookupError, workspacePathProblem } from "./code-navigation.js";
import { inside } from "./lsp-roots.js";
import { programFinder } from "./program-finder.js";

const maxMatches = 50;
export const astGrepSetup = "Structural search needs ast-grep on PATH (npm install -g @ast-grep/cli, cargo install ast-grep, or winget install ast-grep).";

// Uses an installed ast-grep. npm's .cmd shim needs a shell, so its bundled executable is used instead.
export function findAstGrep(cwd, path = process.env.PATH) {
  const { directories, has, executable, outsideWorkspace } = programFinder(cwd, path);
  const direct = executable("ast-grep");
  if (direct) return direct;
  if (process.platform !== "win32") return undefined;
  return directories.filter((dir) => has(dir, "ast-grep.cmd") && outsideWorkspace(join(dir, "ast-grep.cmd"), constants.R_OK))
    // Global installs keep the package beside the shim; local ones put the shim in node_modules/.bin.
    .flatMap((dir) => [join(dir, "node_modules", "@ast-grep", "cli", "ast-grep.exe"), join(dirname(dir), "@ast-grep", "cli", "ast-grep.exe")])
    .find((file) => outsideWorkspace(file, constants.X_OK));
}

export function structuralSearch({ program, cwd, pattern, language, path = ".", signal }) {
  if (!program) throw new SymbolLookupError(astGrepSetup);
  const target = resolve(cwd, path.replace(/^@/, ""));
  if (!inside(cwd, target)) throw new SymbolLookupError("Pass a path inside the workspace.");
  checkWorkspacePath(target);
  const excludes = excludedWorkspaceGlobs(cwd).map((glob) => `--globs=${glob}`);
  const args = ["run", "--pattern", pattern, ...(language ? ["--lang", language] : []), ...excludes, "--json=stream", "--", target];
  return new Promise((done, fail) => {
    execFile(program, args, { cwd, signal, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      // ast-grep exits 1 when nothing matches.
      if (error && error.code !== 1) {
        fail(new SymbolLookupError(`ast-grep failed: ${String(stderr || error.message).trim().split("\n")[0].slice(0, 300)}`));
        return;
      }
      const matches = stdout.split("\n").filter(Boolean).flatMap((line) => {
        try {
          const match = JSON.parse(line);
          return workspacePathProblem(resolve(cwd, match.file)) ? [] : [match];
        } catch {
          return [];
        }
      });
      const warning = /ERROR node/.test(stderr) ? "\n[ast-grep could not fully parse the pattern; refine it or pass language.]" : "";
      if (!matches.length) {
        done(`No structural matches for ${JSON.stringify(pattern)}.${warning}`);
        return;
      }
      const rows = matches.slice(0, maxMatches).map(({ file, range, lines, text }) => {
        const label = relative(cwd, resolve(cwd, file)).replaceAll("\\", "/");
        const shown = String(lines ?? text ?? "").split(/\r?\n/)[0].trim().slice(0, 160);
        return `${label}:${range.start.line + 1}:${range.start.column + 1} ${shown}`;
      });
      const more = matches.length > maxMatches ? [`[Showing ${maxMatches} of ${matches.length}. Narrow path or pattern.]`] : [];
      done([`${matches.length} structural matches`, ...rows, ...more].join("\n") + warning);
    });
  });
}
