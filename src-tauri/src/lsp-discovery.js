import { existsSync } from "node:fs";
import { opendir, realpath, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { SymbolLookupError, workspacePathProblem } from "./code-navigation.js";
import { inside, projectRoot } from "./lsp-roots.js";
import { languageFor, selectServer, serverProfiles } from "./lsp-servers.js";
import { unityDescription, unitySetupHint, unityVersionFile } from "./lsp-unity.js";
import { wslMountPath } from "./lsp-wsl.js";

const skipped = new Set([".git", ".hg", ".svn", ".venv", ".next", ".godot", "node_modules", "target", "vendor", "dist", "build"]);
const maxEntries = 800;
const maxGroups = 18;
const profiles = ["typescript", ...Object.keys(serverProfiles)];
const projectHints = {
  rust: "a Cargo.toml", go: "a go.mod or go.work", deno: "a deno.json or deno.jsonc", cue: "a cue.mod/module.cue",
  gleam: "a gleam.toml", elm: "an elm.json", fsharp: "an .fsproj", csharp: "a .csproj", al: "an app.json",
  angular: "an angular.json or tsconfig.json", gdscript: "a project.godot file", csharp_unity: `a Unity ${unityVersionFile}`,
};

export function serverSetupIssue(id, server) {
  if (!server) {
    const profile = serverProfiles[id];
    if (id === "gdscript") return "Godot navigation on Windows needs ARMETIQ_GODOT_EXE set to a Godot 4 editor outside the workspace, without a self-contained _sc_ or ._sc_ marker.";
    if (id === "elixir") return "ElixirLS needs erl on PATH, ARMETIQ_ELIXIR_LIB and ARMETIQ_ELIXIR_LS_BUILD set to installed directories, and Hex installed in MIX_HOME.";
    if (id === "csharp_unity") return "Install the Roslyn language server (dotnet tool install -g roslyn-language-server --prerelease), or let ARMETIQ install it when you open the project.";
    if (profile?.wslEntry) return `Set ARMETIQ_WSL_DISTRO and ${profile.wslEntry} to an installed WSL distribution and an absolute Linux executable path outside the workspace.`;
    if (profile?.entryEnv) return `Install ${profile.command} on PATH and set ${profile.entryEnv} to the installed language server outside the workspace.`;
    return profile ? `Install ${profile.command} and make it available on PATH.` : "No language server for that file type.";
  }
  if (id === "zig" && !server.zigLib) return "Install a compatible Zig toolchain on PATH so ZLS can find its standard library.";
  if (server.unity && !server.compilerPath) return unitySetupHint;
  if (server.compiler && !server.compilerPath) return `Install ${server.compiler} and make it available on PATH before using ${server.label}.`;
  if (server.scriptRunner && !server.scriptRunnerPath) return `Install ${server.scriptRunner} and make it available on PATH before using ${server.label}.`;
  return undefined;
}

export function serverProject(id, workspace, file) {
  const language = serverProfiles[id]?.language ?? id;
  const key = id === "csharp" ? "roslyn" : id === "csharp_unity" ? "unity" : ["angular", "deno", "cpp_ccls"].includes(id) ? id : language;
  return projectRoot(key, workspace, file);
}

export function projectSetupIssue(id) {
  const profile = serverProfiles[id];
  return `${profile.label} needs ${projectHints[id] ?? projectHints[profile.language]} above the source file in this workspace.`;
}

function candidate(id, selected, file, workspace, servers, typescript) {
  const profile = serverProfiles[id];
  const server = servers[id];
  const issue = id === "typescript" ? (typescript ? undefined : "Install workspace TypeScript and add tsconfig.json.")
    : serverSetupIssue(id, server);
  let status;
  if (issue) status = `setup needed: ${issue}`;
  else if (server?.wsl && !wslMountPath(workspace)) status = "setup needed: WSL backends require a workspace on a Windows drive.";
  else if (id !== "typescript" && !serverProject(id, workspace, file)) status = `setup needed: ${projectSetupIssue(id)}`;
  else status = `${server?.wsl ? "WSL configured; executable not checked" : `detected: ${profile?.command ?? "workspace tsserver"}`}${profile?.trustReason ? "; requires project approval" : ""}`;
  const unavailable = [profile?.referencesUnavailable && "references", profile?.diagnosticsUnavailable && "diagnostics"].filter(Boolean);
  const unityRoot = id === "csharp_unity" && serverProject(id, workspace, file);
  if (unityRoot) status += `; ${unityDescription(unityRoot)}`;
  const limit = id === "ansible" ? "; definition only" : id === "angular" ? "; template diagnostics or TS declaration references"
    : unavailable.length ? `; no ${unavailable.join(" or ")}` : "";
  return `${id}${id === selected ? " (automatic)" : " (override)"}: ${status}${limit}`;
}

async function sample(scope, workspace, servers, signal) {
  const pending = [scope];
  const groups = new Map();
  let entries = 0;
  let skippedFolder = false;
  for (const dir of pending) {
    signal?.throwIfAborted();
    let stream;
    try {
      stream = await opendir(dir, { bufferSize: 32 });
    } catch (error) {
      if (dir === scope || !["EACCES", "EPERM", "ENOENT"].includes(error.code)) throw error;
      skippedFolder = true;
      continue;
    }
    for await (const entry of stream) {
      signal?.throwIfAborted();
      if (++entries > maxEntries) return { files: [...groups.values()], partial: true };
      const path = join(dir, entry.name);
      if (workspacePathProblem(path)) continue;
      // Unity's Library folder holds imported package caches, not project source.
      const unityCache = entry.name === "Library" && existsSync(join(dir, unityVersionFile));
      if (entry.isDirectory() && !entry.name.startsWith(".") && !skipped.has(entry.name.toLowerCase()) && !unityCache) pending.push(path);
      if (!entry.isFile()) continue;
      const language = languageFor(path);
      if (!language) continue;
      const key = `${language}:${selectServer(workspace, path, servers)}`;
      if (!groups.has(key)) {
        if (groups.size === maxGroups) return { files: [...groups.values()], partial: true };
        groups.set(key, path);
      }
    }
  }
  return { files: [...groups.values()], partial: skippedFolder };
}

// The automatic server and project root for each sampled source group in the workspace.
export async function workspaceServers(workspace, servers, signal) {
  const { files } = await sample(workspace, workspace, servers, signal);
  return files.map((file) => ({ file, id: selectServer(workspace, file, servers) }))
    .filter(({ id }) => id && id !== "typescript")
    .map((entry) => ({ ...entry, root: serverProject(entry.id, workspace, entry.file) }))
    .filter(({ root }) => root);
}

export async function describeServers(cwd, path, servers, typescript, signal) {
  signal?.throwIfAborted();
  const requested = resolve(cwd, path?.replace(/^@/, "") || ".");
  if (!inside(cwd, requested)) throw new SymbolLookupError("Pass a file or folder inside the workspace.");
  const workspace = await realpath(cwd);
  const scope = await realpath(requested).catch((error) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw new SymbolLookupError("Pass an existing workspace file or folder.");
    throw error;
  });
  if (!inside(workspace, scope)) throw new SymbolLookupError("Pass a file or folder inside the workspace.");
  const problem = workspacePathProblem(scope);
  if (problem) throw new SymbolLookupError(problem);
  const info = await stat(scope);
  if (!info.isFile() && !info.isDirectory()) throw new SymbolLookupError("Pass a regular workspace file or folder.");
  const single = info.isFile();
  const { files, partial } = single ? { files: [scope], partial: false } : await sample(scope, workspace, servers, signal);
  if (!files.length) return `${partial ? "No supported source files found in the workspace sample." : "No supported source files found."} Pass a specific file or folder to check it.`;
  const rows = files.map((file) => {
    const label = relative(workspace, file).replaceAll("\\", "/");
    const selected = selectServer(workspace, file, servers);
    if (!selected) return `${label}: no matching language server profile.`;
    const matches = (id) => selectServer(workspace, file, servers, id) && (single ||
      ((id === "typescript" ? typescript : servers[id]) && id !== "angular" && !serverProfiles[id]?.explicitOnly));
    const ids = [selected, ...profiles.filter((id) => id !== selected && matches(id))];
    return `${label}\n${ids.map((id) => `  ${candidate(id, selected, file, workspace, servers, typescript)}`).join("\n")}`;
  });
  return [...(single ? [] : ["Language servers for sampled workspace files:"]), ...rows, ...(partial ? ["Workspace sample limited. Pass a file or smaller folder for details."] : []),
    ...(single ? [] : ["Pass a file to see all compatible overrides."]),
    "Detected from this session's configuration; no servers were started."].join("\n");
}
