import { excludedWorkspaceGlobs } from "./code-navigation.js";
import { programFinder } from "./program-finder.js";

export function graphGitBinary(cwd) {
  const binary = programFinder(cwd).trustedExecutable("git");
  if (!binary) throw new Error("Code Graph needs an installed Git executable outside the checkout.");
  return binary;
}

export function scopePathspec(cwd) {
  const excluded = excludedWorkspaceGlobs(cwd).filter((glob) => glob.startsWith("!/") && !glob.endsWith("/**"));
  return excluded.map((glob) => `:(exclude,literal)${glob.slice(2).replace(/\\(.)/g, "$1")}`);
}

// A graph query is scoped to the authorized checkout, never the launching shell's Git index or worktree.
export function graphGitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  return { ...env, NoDefaultCurrentDirectoryInExePath: "1", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1" };
}
