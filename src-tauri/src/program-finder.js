import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { inside } from "./lsp-roots.js";

const windows = process.platform === "win32";
const binary = (name) => windows ? `${name}.exe` : name;

// Finds programs on PATH. Programs or npm shims supplied by the selected workspace are never used.
export function programFinder(cwd, path = process.env.PATH ?? "") {
  const root = realpathSync(cwd);
  const directories = path.split(delimiter).map((dir) => dir.replace(/^"|"$/g, ""))
    .filter((dir) => isAbsolute(dir) && !inside(cwd, dir));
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
  return { directories, executable, outsideWorkspace };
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
