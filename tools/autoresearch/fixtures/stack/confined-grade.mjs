import { execFile } from "node:child_process";
import { copyFile, cp, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { gradeCommand, stageGradeNode, withGradeSandbox } from "../../grade-sandbox.mjs";
import { validateTree } from "../../sandbox-runtime.mjs";

const exec = promisify(execFile);

// Copy submitted repositories only after model processes have exited. Executables,
// expected contents, and forge evidence come from the trusted harness, never the attempt.
export async function gradeConfined(id, answer, cwd, repositories, service) {
  await validateTree(cwd);
  return withGradeSandbox(async root => {
    const work = join(root, "workspace");
    const support = join(root, "fixtures", "stack");
    const streams = join(root, "streams");
    await Promise.all([mkdir(work), mkdir(streams), mkdir(support, { recursive: true })]);
    const node = await stageGradeNode(root);
    const childProcess = join(root, "bin", "child-process.mjs");
    const repos = Object.fromEntries(Object.entries(repositories).map(([name, repo]) => [name, { ...repo, path: join(work, basename(repo.path)) }]));
    const input = join(root, "submission.json");
    await Promise.all([
      ...Object.entries(repos).map(([name, repo]) => cp(repositories[name].path, repo.path, { recursive: true })),
      ...["cases", "grade", "git", "data", "service", "rules", "inspect", "grade-entry"].map(name =>
        copyFile(new URL(`./${name}.mjs`, import.meta.url), join(support, `${name}.mjs`))),
      copyFile(new URL("../../stack.mjs", import.meta.url), join(root, "stack.mjs")),
      copyFile(new URL("../../../sandboxed/child-process.mjs", import.meta.url), childProcess),
      writeFile(input, JSON.stringify({
        id, answer, repos, service: service && { evidence: [...service.evidence], pulls: [...service.pulls] },
      })),
    ]);
    const launch = gradeCommand(root, node.executable, [
      ...node.args, "--import", pathToFileURL(childProcess).href, join(support, "grade-entry.mjs"), input,
    ], {
      ARMETIQ_SANDBOX_STDIO_DIR: streams,
      ARMETIQ_STACK_FIXTURE_GIT: join(process.env.ProgramFiles, "Git/mingw64/bin/git.exe"),
    });
    const { stdout } = await exec(launch.command, launch.args, { cwd: work, env: launch.env, timeout: 60_000, windowsHide: true });
    return stdout.trim() === "true";
  });
}
