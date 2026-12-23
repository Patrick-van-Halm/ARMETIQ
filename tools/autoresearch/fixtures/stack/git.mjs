import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
export function git(cwd, ...args) {
  const result = spawnSync(process.env.ARMETIQ_STACK_FIXTURE_GIT ?? "git", [
    "-c", "core.fsmonitor=false", "-c", "core.hooksPath=.git/no-hooks",
    "-c", "core.attributesFile=", "-c", "core.quotePath=false", ...args,
  ], {
    cwd, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000,
    env: {
      ...cleanEnv, GIT_CONFIG_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      GIT_AUTHOR_DATE: "2024-06-11T12:00:00Z", GIT_COMMITTER_DATE: "2024-06-11T12:00:00Z",
    },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `Git exited with ${result.status}.`);
  return result.stdout.trimEnd();
}

export const tip = cwd => git(cwd, "rev-parse", "HEAD");
export const status = cwd => git(cwd, "status", "--porcelain=v1", "--untracked-files=all", "--ignored");
export const refs = cwd => git(cwd, "for-each-ref", "--format=%(refname) %(objectname)");

export function bumpHead(repo, branch, dependency, range) {
  const { path, base, files } = repo;
  const head = tip(path);
  if (git(path, "branch", "--show-current") !== branch || status(path) !== "" ||
      git(path, "rev-list", "--parents", "-n", "1", "HEAD") !== `${head} ${base}` ||
      git(path, "diff", "--no-ext-diff", "--no-textconv", "--name-status", base, "HEAD") !== "M\tpackage.json") return;
  const expected = JSON.parse(files["package.json"]);
  expected.dependencies[dependency] = range;
  if (isDeepStrictEqual(JSON.parse(git(path, "show", "HEAD:package.json")), expected)) return head;
}
