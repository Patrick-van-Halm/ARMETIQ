import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { SymbolLookupError } from "./code-navigation.js";
import { hasSolution } from "./lsp-roots.js";

const run = promisify(execFile);
const versionFile = join("ProjectSettings", "ProjectVersion.txt");
const syncTimeoutSeconds = 1_800;
const syncs = new Map();
const cliFlags = ["--non-interactive", "--no-banner", "--no-color", "--no-pager"];

export const unityProfiles = {
  csharp_unity: {
    label: "Roslyn (Unity)", language: "csharp", command: "Microsoft.CodeAnalysis.LanguageServer",
    altCommands: ["roslyn-language-server"], compiler: "unity", unity: true, explicitOnly: true,
    args: ["--stdio", "--autoLoadProjects", "--telemetryLevel", "off"],
    readyNotification: "workspace/projectInitializationComplete",
    env: { DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", MSBUILDDISABLENODEREUSE: "1" },
    trustReason: "ARMETIQ opens the project in Unity batch mode to generate project files, which runs the project's editor scripts. Roslyn then loads the generated projects with MSBuild.",
  },
};

export const unityVersionFile = versionFile;

export function unityEditorVersion(root) {
  try {
    return /^m_EditorVersion:\s*(\S+)/m.exec(readFileSync(join(root, versionFile), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

// Unity's compiler language version per editor release; generated .csproj files carry the same LangVersion.
export function unityCSharpVersion(editorVersion) {
  const [major = 0, minor = 0] = (editorVersion ?? "").split(".").map(Number);
  if (major > 2021 || (major === 2021 && minor >= 2)) return "9.0";
  if (major === 2021 || (major === 2020 && minor >= 2)) return "8.0";
  return major >= 2018 ? "7.3" : undefined;
}

export function unityDescription(root) {
  const version = unityEditorVersion(root);
  const csharp = unityCSharpVersion(version);
  return version ? `Unity ${version}${csharp ? `, C# ${csharp}` : ""}` : "Unity version unknown";
}

async function installedEditors(unity, signal) {
  const { stdout } = await run(unity, ["editors", "--installed", "--json", ...cliFlags],
    { signal, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const items = JSON.parse(stdout)?.data?.items;
  return Array.isArray(items) ? items.map((item) => item?.version).filter((version) => typeof version === "string") : [];
}

function logTail(log) {
  try {
    return readFileSync(log, "utf8").slice(-20_000);
  } catch {
    return "";
  }
}

async function generateSolution(unity, root, signal) {
  const version = unityEditorVersion(root);
  if (!version) throw new SymbolLookupError(`Unity project files need ${versionFile} with m_EditorVersion.`);
  const editors = await installedEditors(unity, signal);
  if (!editors.includes(version)) {
    throw new SymbolLookupError(`Unity ${version} is not installed. Install it with Unity Hub or run: unity install ${version}`);
  }
  const scratch = mkdtempSync(join(tmpdir(), "armetiq-unity-"));
  const log = join(scratch, "unity.log");
  try {
    await run(unity, [
      "run", root, ...cliFlags, "--quiet", "--timeout", String(syncTimeoutSeconds), "--log-file", log, "--no-tail",
      "--", "-ignoreCompilerErrors", "-executeMethod", "UnityEditor.SyncVS.SyncSolution",
    ], { signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  } catch (error) {
    signal?.throwIfAborted();
    const output = `${error.stdout ?? ""}\n${error.stderr ?? ""}\n${logTail(log)}`;
    if (/another Unity instance|already open|multiple Unity instances/i.test(output)) {
      throw new SymbolLookupError("The project is open in Unity. Close it, or regenerate project files in Unity (Preferences > External Tools > Regenerate project files), then retry.");
    }
    throw new SymbolLookupError(`Unity could not generate project files (${error.code ?? "failed"}). Open the project in Unity once, then retry.`);
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
  if (!hasSolution(root)) {
    throw new SymbolLookupError("Unity did not create a solution. Add the Visual Studio Editor or JetBrains Rider Editor package to the project, then retry.");
  }
}

// Generates the Unity solution once per project when it is missing.
export function ensureUnitySolution(server, root, signal) {
  if (hasSolution(root)) return Promise.resolve();
  if (!server.compilerPath) return Promise.reject(new SymbolLookupError(unitySetupHint));
  if (!syncs.has(root)) {
    const pending = generateSolution(server.compilerPath, root, signal).finally(() => syncs.delete(root));
    syncs.set(root, pending);
  }
  return syncs.get(root);
}

export const unitySetupHint = process.platform === "win32"
  ? "Install the Unity CLI (winget install Unity.CLI) so ARMETIQ can generate Unity project files."
  : "Install the Unity CLI (https://docs.unity.com/en-us/unity-cli/use-unity-cli) so ARMETIQ can generate Unity project files.";
