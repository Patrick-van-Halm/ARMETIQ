import { accessSync, constants, existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { release } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { inside } from "./lsp-roots.js";

const windows = process.platform === "win32";
const binary = (name) => windows ? `${name}.exe` : name;
// WSL appends Windows PATH entries under /mnt/<drive>. Their shims (npm, npx) run Windows programs
// that cannot handle Linux paths; Windows npm overflows its stack on \\wsl.localhost folders.
const wslInterop = process.platform === "linux" && /microsoft/i.test(release());
const windowsMount = (dir) => wslInterop && /^\/mnt\/[a-z](\/|$)/i.test(dir);

// A short-lived name filter, never an authorization check. Only bulk Windows lookups
// amortize the cost of listing PATH. Always verify a match on the filesystem.
export function pathLookup(directories, { bulk = false } = {}) {
  const dirs = [...new Set(directories.filter(Boolean))];
  const entries = new Map();
  if (windows && bulk) {
    for (const dir of dirs) {
      try {
        entries.set(dir, new Set(readdirSync(dir).map(file => file.toLowerCase())));
      } catch (error) {
        // Some locations allow access by name but not enumeration. Probe those directly.
        if (error.code === "ENOENT" || error.code === "ENOTDIR") entries.set(dir, new Set());
      }
    }
  }
  function has(dir, file) {
    const names = entries.get(dir);
    return (!names || names.has(file.toLowerCase())) && existsSync(join(dir, file));
  }
  return { dirs, has };
}

// Finds programs on PATH. Programs or npm shims supplied by the selected workspace are never used.
export function programFinder(cwd, path = process.env.PATH ?? "", options) {
  const root = realpathSync(cwd);
  const allowedDirectory = (dir) => isAbsolute(dir) && !windowsMount(dir) && !inside(cwd, dir);
  const allowed = path.split(delimiter).map((dir) => dir.replace(/^"|"$/g, "")).filter(allowedDirectory);
  const { dirs: directories, has } = pathLookup(allowed, options);
  function outsideWorkspace(file, mode, directory = false) {
    try {
      if (!file || !isAbsolute(file) || inside(cwd, file)) return undefined;
      const canonical = realpathSync(file);
      if (inside(root, canonical)) return undefined;
      const stat = statSync(canonical);
      if (directory ? !stat.isDirectory() : !stat.isFile()) return undefined;
      accessSync(canonical, mode);
      return canonical;
    } catch {
      return undefined;
    }
  }
  function findExecutable(name, candidates) {
    const file = binary(name);
    for (const dir of candidates) {
      if (!has(dir, file)) continue;
      const path = join(dir, file);
      const canonical = outsideWorkspace(path, constants.X_OK);
      if (canonical && outsideWorkspace(dir, constants.F_OK, true)) return { path, canonical };
    }
  }
  function executable(name) {
    return findExecutable(name, directories)?.path ?? appAlias(directories, name);
  }
  // Use only a verified file, not an opaque Windows app alias or an unresolved PATH entry.
  function trustedExecutable(name, preferredDirectory) {
    const candidates = preferredDirectory && allowedDirectory(preferredDirectory)
      ? [preferredDirectory, ...directories] : directories;
    return findExecutable(name, candidates)?.canonical;
  }
  // Invoke npm's CLI directly on Windows: npm.cmd needs a shell and reparses argv.
  function npm(args) {
    const file = executable(windows ? "node" : "npm");
    if (!file || !windows) return file && { file, args };
    const cli = outsideWorkspace(join(dirname(file), "node_modules", "npm", "bin", "npm-cli.js"), constants.R_OK);
    return cli && { file, args: [cli, ...args] };
  }
  return { directories, has, executable, trustedExecutable, outsideWorkspace, npm };
}

// Windows app execution aliases (winget, MSIX installs) cannot be stat'ed, only detected and run.
function appAlias(directories, name) {
  if (!windows) return undefined;
  return directories.filter((dir) => /[\\/]Microsoft[\\/]WindowsApps$/i.test(dir)).map((dir) => join(dir, binary(name)))
    .find((file) => {
      try {
        return lstatSync(file).isSymbolicLink() || lstatSync(file).size === 0;
      } catch {
        return false;
      }
    });
}
