// The stack contract scan for one local folder: runs `git grep` here instead of through the stack helper.
import { execFile } from "node:child_process";
import { basename } from "node:path";
import { contractPatterns, contractReport, parseContracts } from "./stack-contracts.js";

const outputLimit = 600_000;
const perFile = "--max-count=40";
// Keep in step with EXCLUDES in stack_search.rs.
const excludes = ["node_modules", "dist", "build", "target", "vendor", ".next"].map((dir) => `:(exclude,glob)**/${dir}/**`)
  .concat([":(exclude,glob)**/*.min.js", ":(exclude,glob)**/*.lock", ":(exclude,glob)**/package-lock.json"]);

function git(cwd, args, signal) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, signal, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr: stderr || error?.message || "" });
    });
  });
}

/** Matching lines as `path:line:text`; falls back to `--no-index` outside a Git checkout. */
export async function grepContracts(cwd, signal) {
  const patterns = contractPatterns.flatMap((pattern) => ["-e", pattern]);
  const run = (mode) => git(cwd, ["grep", "-n", "-I", "-E", "--no-color", "--full-name", ...mode, perFile, ...patterns, "--", ".", ...excludes], signal);
  let result = await run(["--untracked"]);
  if (result.code === 128 && /not a git repository/i.test(result.stderr)) result = await run(["--no-index"]);
  if (result.code === 1) return { text: "", truncated: false };
  if (result.code !== 0) throw new Error(result.stderr.trim().split("\n")[0] || `git grep exited with ${result.code}`);
  const truncated = result.stdout.length > outputLimit;
  return { text: truncated ? result.stdout.slice(0, result.stdout.lastIndexOf("\n", outputLimit)) : result.stdout, truncated };
}

/** The contract report for the folder at `cwd`. */
export async function localContracts(cwd, signal) {
  const repo = basename(cwd) || cwd;
  try {
    const { text, truncated } = await grepContracts(cwd, signal);
    return { text: contractReport([{ repo, rows: parseContracts(repo, text), truncated }], "this repo"), isError: false };
  } catch (error) {
    return { text: `Could not scan ${repo}: ${error instanceof Error ? error.message : String(error)}`, isError: true };
  }
}
