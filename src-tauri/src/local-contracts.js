// The stack contract scan for one local folder: runs `git grep` here instead of through the stack helper.
import { execFile } from "node:child_process";
import { basename, resolve } from "node:path";
import { graphGitBinary, graphGitEnv, scopePathspec } from "./graph-git-env.js";
import { contractError, contractFileLimit, contractPatterns, contractReport, contractScan, contractSourceLimit, selectContractProject } from "./stack-contracts.js";
// Keep in step with EXCLUDES in stack_search.rs.
const excludes = ["node_modules", "dist", "build", "target", "vendor", ".next"].map((dir) => `:(exclude,glob)**/${dir}/**`)
  .concat([":(exclude,glob)**/*.min.js", ":(exclude,glob)**/*.lock", ":(exclude,glob)**/package-lock.json"]);

function git(cwd, args, signal) {
  return new Promise((resolve) => {
    execFile(graphGitBinary(cwd), ["-c", "core.fsmonitor=false", ...args], { cwd, signal, env: graphGitEnv(), maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr: stderr || error?.message || "" });
    });
  });
}

/** Matching lines as `path:line:text`; falls back to `--no-index` outside a Git checkout. */
export async function grepContracts(cwd, signal) {
  const patterns = contractPatterns.flatMap((pattern) => ["-e", pattern]);
  async function run(mode) {
    const nested = scopePathspec(cwd);
    const args = ["grep", "-n", "-I", "-E", "--no-color", "--no-textconv", ...mode, ...patterns, "--", ".", ...excludes, ...nested];
    const result = await git(cwd, [args[0], contractFileLimit, ...args.slice(1)], signal);
    // Older Git versions do not support --max-count, as in stack_search.rs.
    return result.code === 129 ? git(cwd, args, signal) : result;
  }
  let result = await run(["--untracked"]);
  if (result.code === 128 && /not a git repository/i.test(result.stderr)) result = await run(["--no-index"]);
  if (result.code === 1) return { text: "", truncated: false };
  if (result.code !== 0) throw new Error(result.stderr.trim().split("\n")[0] || `git grep exited with ${result.code}`);
  const output = Buffer.from(result.stdout);
  const truncated = output.length > contractSourceLimit;
  const newline = output.lastIndexOf(0x0a, contractSourceLimit - 1);
  return { text: truncated ? output.subarray(0, Math.max(newline, 0)).toString() : result.stdout, truncated };
}

/** The contract report for the folder at `cwd`. */
export async function localContracts(cwd, signal, project) {
  const root = resolve(cwd);
  const repo = `1:${basename(root) || root}`;
  if (signal?.aborted) return contractError("Contract scan cancelled.");
  const { error } = selectContractProject(project, [repo]);
  if (error) return contractError(error);
  try {
    const { text, truncated } = await grepContracts(cwd, signal);
    if (!signal?.aborted) return contractReport([contractScan(repo, text, truncated)], "local folder");
  } catch {
    if (!signal?.aborted) return contractReport([{ repo, error: true }], "local folder");
  }
  return contractError("Contract scan cancelled.");
}
