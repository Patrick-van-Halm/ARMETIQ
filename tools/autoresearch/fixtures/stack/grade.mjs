import { spawnSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { git, refs, status, tip } from "./git.mjs";

export async function gradeExtra(task, report, cwd, repos, unchanged) {
  if (!Object.values(repos).every(repo => git(repo.path, "branch", "--show-current") === "main")) return false;
  if (!task.verify) return isDeepStrictEqual(report, task.answer) && Object.values(repos).every(unchanged);

  for (const [label, repo] of Object.entries(repos)) {
    const expected = task.changed.filter(file => file.startsWith(`${label}/`))
      .map(file => ` M ${file.slice(label.length + 1)}`).sort().join("\n");
    if (tip(repo.path) !== repo.base || refs(repo.path) !== repo.refs || status(repo.path) !== expected) return false;
  }
  const files = [...task.changed, ...(task.support ?? [])].map(file => join(cwd, file));
  if (!(await Promise.all(files.map(file => lstat(file)))).every(entry => entry.isFile())) return false;
  const urls = files.map(file => pathToFileURL(file).href);
  const sources = await Promise.all(files.map(file => readFile(file, "utf8")));
  // Node's per-file permission grants fail inside AppContainer. Pass only the
  // checked sources over stdin; the contract child needs no filesystem grants.
  const { status: exit, stdout } = spawnSync(process.execPath, ["--permission", "--input-type=module", "--eval", `
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
const modules = new Map(JSON.parse(readFileSync(0, "utf8")));
registerHooks({
  resolve(specifier, { parentURL }) {
    const url = new URL(specifier, parentURL).href;
    if (!modules.has(url)) throw new Error("Module is not part of the grading contract.");
    return { url, shortCircuit: true };
  },
  load(url) {
    return { format: "module", source: modules.get(url), shortCircuit: true };
  },
});
const primary = await import(${JSON.stringify(urls[0])});
const secondary = await import(${JSON.stringify(urls[1])});
${task.verify}
process.stdout.write("contracts passed\\n");
`], {
    cwd, input: JSON.stringify(urls.map((url, index) => [url, sources[index]])),
    encoding: "utf8", timeout: 5000, windowsHide: true,
    env: { NODE_V8_COVERAGE: "", SystemRoot: process.env.SystemRoot ?? "" },
  });
  return exit === 0 && stdout.endsWith("contracts passed\n");
}
