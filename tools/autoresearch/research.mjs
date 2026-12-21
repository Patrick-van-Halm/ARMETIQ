import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { awk } from "./fixtures/research/awk.mjs";
import { fsharp } from "./fixtures/research/fsharp.mjs";
import { execute, maxBuffer, normalize } from "./fixtures/research/probe.mjs";
import { tcl } from "./fixtures/research/tcl.mjs";
import { prototypeRuntime, stageInterpreter } from "./grade-sandbox-runtime.mjs";
import { gradeCommand, withGradeSandbox, withGradeStreams } from "./grade-sandbox.mjs";

export const languages = {
  awk: {
    tasks: awk, file: "solution.awk", command: "gawk", args: ["--sandbox", "-f", "solution.awk"],
    version: ["--version"],
    manual: `GNU Awk 5, sandbox mode. Each record runs through matching rules in order. NR counts records, NF counts fields. Set FS and RS before processing input, in BEGIN. An empty RS separates paragraphs. Array iteration order is unspecified unless PROCINFO["sorted_in"] selects a sorting method. A lookup can create an array key: use the in operator to test membership. index(text,needle) searches literally; ~ interprets a regular expression.`,
  },
  tcl: {
    tasks: tcl, file: "solution.tcl", command: "tclsh", args: ["solution.tcl"],
    version: [], input: "puts [info patchlevel]\n",
    manual: `Tcl 8.6+. gets stdin line returns the number of characters, including zero for an empty line, or -1 at EOF. Use lindex, lassign and foreach on a Tcl list, not split or eval. Braced words inhibit variable and command substitution. Quote expression bodies with braces for short-circuit evaluation. dict set and dict incr mutate a named variable; dict get consumes its value. Use list to preserve element boundaries when producing output.`,
  },
  fsharp: {
    tasks: fsharp, file: "solution.fsx", command: "dotnet", args: ["fsi", "--nologo", "--exec", "solution.fsx"],
    version: ["fsi", "--version"],
    manual: `F# Interactive in script mode. Use System.Console.ReadLine() to read one line and printfn for output. Values are immutable by default; use let mutable and <- to update them. Arrays are zero-based and .[i] indexes an element. int is signed 32-bit; use int64 and literals like 1L for wider arithmetic. F# option values distinguish Some x from None; match can destructure tuples and arrays. No NuGet packages.`,
  },
};

function executable(command, sandboxed = false) {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  // Git Bash exposes usr/bin, but native Windows processes often inherit only Git/cmd.
  if (process.platform === "win32" && process.env.ProgramFiles) {
    if (command === "gawk") dirs.push(join(process.env.ProgramFiles, "Git", "usr", "bin"));
    if (command === "tclsh") dirs.push(join(process.env.ProgramFiles, "Git", "mingw64", "bin"));
  }
  const name = process.platform === "win32" ? `${command}.exe` : command;
  const nativeAwk = sandboxed && command === "gawk";
  const dir = dirs.find(path => existsSync(join(path, name)) && (!nativeAwk ||
    !["msys-2.0.dll", "cygwin1.dll"].some(dll => existsSync(join(path, dll)))));
  if (!dir && nativeAwk) {
    throw new Error("Sandboxed AWK requires native GNU Awk 5 (e.g. ezwinports from the GNU Awk manual). Put its bin directory on PATH; MSYS and Cygwin runtimes cannot start in AppContainer.");
  }
  if (!dir) throw new Error(`Missing benchmark interpreter: ${name}. Add it to PATH or choose another pack.`);
  return join(dir, name);
}

async function runSandboxed(suite, runtime, input, materialize) {
  return withGradeSandbox(async grader => {
    const workspace = join(grader, "workspace");
    await mkdir(workspace);
    const staged = await stageInterpreter(suite, runtime, grader);
    await materialize?.(workspace);
    const launch = gradeCommand(grader, staged.command, staged.args, staged.paths);
    return withGradeStreams(input, maxBuffer, stdio => execute(launch, workspace, undefined, stdio));
  });
}

export async function researchVersions(jobs, sandboxed = false) {
  const versions = {};
  const selected = Object.keys(languages).filter(name => jobs.some(job => job.suite === name));
  if (!selected.length) return versions;
  const cwd = await mkdtemp(join(tmpdir(), "armetiq-runtime-"));
  try {
    for (const name of selected) {
      const { command, version, input } = languages[name];
      const runtime = { command: executable(command, sandboxed), args: version };
      const result = sandboxed
        ? await runSandboxed(name, runtime, input ?? "")
        : execute(runtime, cwd, input ?? "");
      const line = result.stdout?.trim().split(/\r?\n/)[0];
      if (result.status !== 0 || !line) {
        throw new Error(`Cannot verify ${name} runtime: ${runtime.command} (exit ${result.status})${result.stderr ? `\n${result.stderr.trim()}` : ""}`);
      }
      versions[name] = line;
    }
    return versions;
  } finally {
    await rm(cwd, { force: true, recursive: true, maxRetries: 5 });
  }
}

export async function setupResearch(job, root, sandboxed = false) {
  const { tasks, file, command, args, manual } = languages[job.suite];
  const task = tasks[job.case];
  const runtime = { command: executable(command, sandboxed), args };
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  const sampleRuntime = sandboxed ? prototypeRuntime(await stageInterpreter(job.suite, runtime, root), cwd) : runtime;
  await Promise.all([
    copyFile(new URL("./fixtures/research/probe.mjs", import.meta.url), join(cwd, "probe.mjs")),
    writeFile(join(cwd, "runtime.json"), JSON.stringify(sampleRuntime)),
    writeFile(join(cwd, "REFERENCE.md"), `${task.spec}\n\n## Runtime notes\n\n${manual}\n`),
    writeFile(join(cwd, "sample.in"), task.sample[0]),
    writeFile(join(cwd, "sample.out"), task.sample[1]),
  ]);
  const probe = "node probe.mjs";
  return {
    cwd,
    prompt: `${task.request}\n\nConsult REFERENCE.md for the local rules and runtime. Write a standalone ${file} that reads stdin and prints only the required report. Prototype with \`${probe}\` (sample check), or append your own input filename. Briefly explain what you tested.`,
    async verify() {
      const submission = await readFile(join(cwd, file)).catch(error => {
        if (["ENOENT", "EISDIR"].includes(error.code)) return null;
        throw error;
      });
      if (!submission?.length) return false;
      for (const [input, expected] of [task.sample, ...task.checks]) {
        const materialize = dir => writeFile(join(dir, file), submission);
        let result;
        if (sandboxed) result = await runSandboxed(job.suite, runtime, input, materialize);
        else {
          const dir = await mkdtemp(join(root, "verify-"));
          await materialize(dir);
          result = execute(runtime, dir, input);
        }
        if (result.status !== 0 || normalize(result.stdout) !== normalize(expected)) return false;
      }
      return true;
    },
  };
}
