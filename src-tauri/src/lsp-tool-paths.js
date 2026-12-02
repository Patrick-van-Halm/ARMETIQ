import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const windows = process.platform === "win32";

// ARMETIQ-owned install location for language servers. It is never added to the user's PATH.
export function toolsHome(env = process.env) {
  if (env.ARMETIQ_LSP_TOOLS_DIR) return env.ARMETIQ_LSP_TOOLS_DIR;
  const base = windows ? env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local")
    : env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(base, "app.armetiq.desktop", "language-servers");
}

export const managedDotnet = (env) => join(toolsHome(env), "dotnet");
export const managedNpm = (env) => join(toolsHome(env), "npm");
export const managedGo = (env) => join(toolsHome(env), "go", "bin");

// Extra directories searched after PATH: ARMETIQ-installed servers and default Unity CLI locations.
export function managedDirectories(env = process.env) {
  const unity = windows ? (env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, "Unity", "bin")] : []) : [join(homedir(), ".local", "bin")];
  return [join(managedNpm(env), "node_modules", ".bin"), managedDotnet(env), managedGo(env), ...unity];
}

// RID-specific dotnet tools install a .cmd shim on Windows; find the real executable in the tool store instead.
export function dotnetToolEntries(command, env = process.env) {
  const name = windows ? `${command}.exe` : command;
  const roots = [managedDotnet(env), join(homedir(), ".dotnet", "tools")];
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name === name) found.push(join(dir, entry.name));
      else if (entry.isDirectory() && depth < 7) walk(join(dir, entry.name), depth + 1);
    }
  };
  for (const root of roots) walk(join(root, ".store", command.toLowerCase()), 0);
  // Newest version directory sorts last.
  return found.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}
