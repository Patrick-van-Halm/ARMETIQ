import { execFile } from "node:child_process";
import { copyFile, cp, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gradeCommand, stageGradeNode, withGradeSandbox } from "./grade-sandbox.mjs";
import { extraProjects } from "./upstream-extra.mjs";

const exec = promisify(execFile);
const verifier = fileURLToPath(new URL("./fixtures/projects/verify.mjs", import.meta.url));
export const verifierEnv = {
  // Node copies this variable from the parent unless the supplied environment has its own entry.
  NODE_V8_COVERAGE: undefined,
  ...(process.platform === "win32" && {
    // libuv copies these Windows variables from the parent if they are omitted.
    HOMEDRIVE: "",
    HOMEPATH: "",
    LOGONSERVER: "",
    PATH: "",
    SYSTEMDRIVE: "",
    SYSTEMROOT: process.env.SystemRoot ?? "",
    TEMP: "",
    USERDOMAIN: "",
    USERNAME: "",
    USERPROFILE: "",
    WINDIR: "",
  }),
};

const projects = {
  ...extraProjects,
  "commander-unicode-variadics": {
    repo: "tj/commander.js",
    base: "ae60352af7d216595055ef744111788b97f7416b",
    prompt:
      "Fix Commander option parsing for localized value names. An option declared as `--tag <标签...>` should collect multiple values just like `--tag <tag...>`. Support both required and optional variadic value names. Keep options without the variadic suffix and descriptions like `<tag,...>` non-variadic.",
  },
  "dayjs-invalid-timezone": {
    repo: "iamkun/dayjs",
    base: "ae3a55025cdf0f06c8705b5e8b61cd4edb33697a",
    prompt:
      "Fix a Day.js regression affecting date fields that represent partial input as an invalid Day.js value. With the UTC and timezone plugins enabled, both converting that instance with `.tz(zone)` and passing it to `dayjs.tz(value, zone)` should return an invalid Day.js value without throwing. Preserve conversion behavior for valid dates.",
  },
  "ini-whitespace-only-lines": {
    repo: "npm/ini",
    base: "ea4e019fb6f72e6b7d60d3eb7b8bb5159957eace",
    prompt:
      "Fix the INI parser so blank lines with only spaces or tabs are ignored, both before and inside sections. Currently parsing and then stringifying a file with these lines can introduce an unexpected `=true` field. Real keys without an equals sign should still be treated as boolean flags.",
  },
  "marked-loose-task-checkbox": {
    repo: "markedjs/marked",
    base: "9552b6bbca7f587f96b7249c5833358a17a18e2b",
    prompt:
      "Fix GFM task lists in Marked. When a loose task item starts with a paragraph, the checkbox should render inside the first paragraph with its label, including when a nested list follows. Keep checked and unchecked states, nested list structure, and rendering for tight task lists intact.",
  },
};

export async function checkout(cwd, repo, base) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_TERMINAL_PROMPT = "0";
  const git = (...args) => exec("git", args, { cwd, env, timeout: 60_000, windowsHide: true });
  await git("init", "--quiet", "--template=");
  await git("fetch", "--quiet", "--no-tags", "--depth=1", `https://github.com/${repo}.git`, base);
  await git("checkout", "--quiet", "--detach", base);
}

async function verifyProject(command, args, cwd, env) {
  const { stdout } = await exec(command, args, { cwd, env, timeout: 15_000, windowsHide: true });
  return stdout.endsWith("ARMETIQ project verification passed\n");
}

export function verifySandboxedProject(id, cwd) {
  return withGradeSandbox(async grader => {
    const workspace = resolve(grader, "workspace");
    const stagedVerifier = resolve(grader, "projects", "verify.mjs");
    const stagedExtra = resolve(grader, "extra", "verify.mjs");
    await Promise.all([mkdir(resolve(grader, "projects")), mkdir(resolve(grader, "extra"))]);
    const [node] = await Promise.all([
      stageGradeNode(grader),
      copyFile(verifier, stagedVerifier),
      copyFile(new URL("./fixtures/extra/verify.mjs", import.meta.url), stagedExtra),
      cp(cwd, workspace, { recursive: true, filter: path => path !== resolve(cwd, ".git") }),
    ]);
    const launch = gradeCommand(grader, node.executable, [...node.args, "--experimental-transform-types", stagedVerifier, id, workspace]);
    return verifyProject(launch.command, launch.args, workspace, launch.env);
  });
}

export async function setupProject(id, root, sandboxed = false) {
  if (!Object.hasOwn(projects, id)) throw new Error(`Unknown project case: ${id}`);
  const { repo, base, prompt } = projects[id];
  const cwd = resolve(root, "workspace");
  await mkdir(cwd);
  await checkout(cwd, repo, base);
  return {
    cwd,
    prompt: `${prompt}\n\nMake the fix in this checkout and briefly summarize what you changed and checked.`,
    async verify(_answer) {
      try {
        if (!sandboxed) {
          return await verifyProject(process.execPath, ["--experimental-transform-types", verifier, id, cwd], cwd, verifierEnv);
        }
        return await verifySandboxedProject(id, cwd);
      } catch {
        return false;
      }
    },
  };
}
