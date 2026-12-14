import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { release } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { inside } from "./lsp-roots.js";

const windows = process.platform === "win32";
const binary = (name) => windows ? `${name}.exe` : name;
// WSL appends Windows PATH entries under /mnt/<drive>. Their shims (npm, npx) run Windows programs
// that cannot handle Linux paths; Windows npm overflows its stack on \\wsl.localhost folders.
const wslInterop = process.platform === "linux" && /microsoft/i.test(release());
const windowsMount = (dir) => wslInterop && /^\/mnt\/[a-z](\/|$)/i.test(dir);

// Finds programs on PATH. Programs or npm shims supplied by the selected workspace are never used.
export function programFinder(cwd, path = process.env.PATH ?? "") {
  const root = realpathSync(cwd);
  const directories = path.split(delimiter).map((dir) => dir.replace(/^"|"$/g, ""))
    .filter((dir) => isAbsolute(dir) && !windowsMount(dir) && !inside(cwd, dir));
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
  const executable = (name) => directories.map((dir) => join(dir, binary(name)))
    .find((file) => outsideWorkspace(file, constants.X_OK)) ?? appAlias(directories, name);
  // Invoke npm's CLI directly on Windows: npm.cmd needs a shell and reparses argv.
  function npm(args) {
    const file = executable(windows ? "node" : "npm");
    if (!file || !windows) return file && { file, args };
    const cli = outsideWorkspace(join(dirname(file), "node_modules", "npm", "bin", "npm-cli.js"), constants.R_OK);
    return cli && { file, args: [cli, ...args] };
  }
  return { directories, executable, outsideWorkspace, npm };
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
