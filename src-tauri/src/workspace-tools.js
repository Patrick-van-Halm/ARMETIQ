// project_info, git and check: the orientation, repository and verification steps models otherwise
// spread over several shell lookups, each returned as short cleaned text.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { delimiter, extname, join, resolve } from "node:path";
import { createLocalBashOperations } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { workspacePathProblem } from "./code-navigation.js";
import { otherSessionEdits } from "./mutation-check.js";
import { pathLookup, programFinder } from "./program-finder.js";
import { registerProcessStatus } from "./process-status.js";
import { registerWaitFor } from "./wait-for.js";
import { checkoutLogReference, cleanDiff, cleanStatus, diffHeader, list, summarizeRun } from "./run-output.js";
import { exposure } from "./tool-exposure.js";
import { redactTranscriptText } from "./transcript-redaction.js";

const text = (body, isError = false) => ({ content: [{ type: "text", text: body }], details: {}, ...(isError ? { isError } : {}) });

function run(command, args, cwd, signal) {
  return new Promise((done) => {
    execFile(command, args, { cwd, signal, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) =>
      done({ ok: !error, stdout: String(stdout ?? ""), stderr: String(stderr ?? error?.message ?? "") }));
  });
}
const git = (args, cwd, signal) => run("git", ["-c", "core.quotepath=off", "--no-pager", ...args], cwd, signal);
const firstLine = (value) => value.trim().split("\n")[0] ?? "";

function registerGit(pi, cwd) {
  pi.registerTool({
    name: "git",
    exposure: exposure("git"),
    label: "Git",
    description: "Read-only Git: status (branch, upstream, ahead/behind), diff (staged/ref), log, show (commit patch, default HEAD).",
    promptSnippet: "Repository status, diffs and history",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("status"), Type.Literal("diff"), Type.Literal("log"), Type.Literal("show")]),
      path: Type.Optional(Type.String({ description: "Limit to this file or folder" })),
      ref: Type.Optional(Type.String({ description: "Commit, branch or range" })),
      staged: Type.Optional(Type.Boolean({ description: "diff: staged changes" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "log: commits (default 10)" })),
    }),
    async execute(_id, { action, path, ref, staged, limit }, signal, _onUpdate, ctx) {
      const root = ctx?.cwd ?? cwd;
      if (ref !== undefined && (!ref.trim() || ref.startsWith("-") || /[\0\r\n]/.test(ref))) return text("Invalid Git ref.", true);
      const scope = path ? ["--", path] : ["--"];
      const refs = ref ? [ref] : [];
      if (action === "status") {
        const status = await git(["status", "--porcelain=v1", "--branch", "--untracked-files=all", ...scope], root, signal);
        if (!status.ok) return text(firstLine(status.stderr), true);
        // Untracked files contribute neither a HEAD diff nor cross-session edit warnings.
        if (!path && status.stdout.split("\n").every((row) => !row || row.startsWith("## ") || row.startsWith("?? "))) {
          return text(cleanStatus(status.stdout));
        }
        const stat = await git(["diff", "--shortstat", "HEAD", ...scope], root, signal);
        const summary = stat.ok && stat.stdout.trim() ? `\n${stat.stdout.trim().replace(/ changed|\(\+\)|\(-\)/g, "")}` : "";
        return text(cleanStatus(status.stdout) + summary + await otherSessionEdits(root, status.stdout));
      }
      if (action === "log") {
        const log = await git(["log", `-n${limit ?? 10}`, "--date=short", "--format=%h %ad %an: %s", ...refs, ...scope], root, signal);
        return log.ok ? text(log.stdout.trim() || "No commits.") : text(firstLine(log.stderr), true);
      }
      if (action === "show") {
        const show = await git(["show", "-U2", "--no-color", "--no-ext-diff", "--format=%h %ad %an%n%n%B", "--date=short", ref ?? "HEAD", ...scope], root, signal);
        if (!show.ok) return text(firstLine(show.stderr), true);
        const at = show.stdout.search(diffHeader);
        const head = (at < 0 ? show.stdout : show.stdout.slice(0, at)).trim().replace(/\n{3,}/g, "\n\n");
        return text(at < 0 ? head : `${head}\n\n${cleanDiff(show.stdout.slice(at))}`);
      }
      const diff = await git(["diff", "-U2", "--no-color", "--no-ext-diff", ...(staged ? ["--cached"] : []), ...refs, ...scope], root, signal);
      return diff.ok ? text(cleanDiff(diff.stdout)) : text(firstLine(diff.stderr), true);
    },
  });
}

const languages = {
  ".ts": "TypeScript", ".tsx": "TypeScript", ".mts": "TypeScript", ".cts": "TypeScript", ".js": "JavaScript", ".jsx": "JavaScript",
  ".mjs": "JavaScript", ".cjs": "JavaScript", ".py": "Python", ".rs": "Rust", ".go": "Go", ".java": "Java", ".kt": "Kotlin",
  ".cs": "C#", ".c": "C", ".h": "C/C++", ".cpp": "C++", ".cc": "C++", ".hpp": "C++", ".rb": "Ruby", ".php": "PHP",
  ".swift": "Swift", ".vue": "Vue", ".svelte": "Svelte", ".lua": "Lua", ".sh": "Shell", ".ps1": "PowerShell", ".dart": "Dart",
  ".scala": "Scala", ".ex": "Elixir", ".exs": "Elixir", ".zig": "Zig",
};
const skipDirs = new Set([".git", "node_modules", "dist", "build", "target", ".venv", "venv", "__pycache__", ".next", "out", "vendor", "coverage"]);
const runners = ["jest", "vitest", "mocha", "ava", "jasmine", "playwright", "tsc", "tsx", "ts-node", "eslint", "biome", "prettier"];
const programs = ["node", "npm", "pnpm", "yarn", "bun", "deno", "python", "python3", "py", "uv", "pytest", "poetry", "cargo", "go", "dotnet", "java", "mvn", "gradle", "make", "ruby"];

function projectPrograms() {
  const { dirs, has } = pathLookup((process.env.PATH ?? "").split(delimiter), { bulk: true });
  const extensions = windows ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  const suffixes = [...new Set(extensions.flatMap(ext => [ext.toLowerCase(), ext]))];
  return name => dirs.some(dir => suffixes.some(ext => has(dir, name + ext)));
}

function walk(root, limit = 20_000) {
  const files = [];
  const queue = [[root, 0]];
  while (queue.length && files.length < limit) {
    const [dir, depth] = queue.shift();
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name) && !entry.name.startsWith(".") && depth < 6 && !workspacePathProblem(path)) queue.push([path, depth + 1]);
      } else if (!entry.isSymbolicLink() || !workspacePathProblem(path)) files.push(path.slice(root.length + 1).replaceAll("\\", "/"));
    }
  }
  return files;
}

const readJson = (file) => {
  if (workspacePathProblem(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const readText = (file) => {
  if (workspacePathProblem(file)) return "";
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

function nodeFacts(root, has, files) {
  const lines = [];
  const pkg = readJson(join(root, "package.json"));
  if (!pkg) return { lines, test: null };
  const manager = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lockb") || has("bun.lock") ? "bun" : "npm";
  const scripts = Object.entries(pkg.scripts ?? {});
  lines.push(`Node package${pkg.name ? ` ${pkg.name}` : ""} · ${manager}${pkg.type === "module" ? " · ESM" : ""}`);
  if (scripts.length) lines.push(`Scripts: ${scripts.slice(0, 12).map(([name, body]) => `${name} = ${String(body).slice(0, 80)}`).join("; ")}`);
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  const bin = join(root, "node_modules", ".bin");
  const installed = existsSync(join(root, "node_modules"));
  const local = existsSync(bin) ? runners.filter((name) => existsSync(join(bin, name)) || existsSync(join(bin, `${name}.cmd`))) : [];
  const wanted = runners.filter((name) => deps.includes(name) && !local.includes(name));
  lines.push(installed
    ? `node_modules installed${local.length ? `; local tools: ${local.join(", ")}` : ""}${wanted.length ? `; declared but not installed: ${wanted.join(", ")}` : ""}`
    : `node_modules not installed${deps.length ? ` (${deps.length} dependencies declared)` : ""}`);
  const testScript = pkg.scripts?.test;
  const nodeTests = files.some((file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file));
  const test = testScript && !/no test specified/.test(testScript) ? `${manager} test  (${testScript})` : nodeTests ? "node --test" : null;
  return { lines, test };
}

function pythonFacts(root, has, files, onPath) {
  const lines = [];
  const pyproject = readText(join(root, "pyproject.toml"));
  const python = pyproject || has("setup.py") || has("requirements.txt") || files.some((file) => file.endsWith(".py"));
  if (!python) return { lines, test: null };
  const tool = has("uv.lock") ? "uv" : /\[tool\.poetry\]/.test(pyproject) ? "poetry" : null;
  const env = [".venv", "venv"].find((dir) => existsSync(join(root, dir)));
  lines.push(`Python${pyproject ? " · pyproject.toml" : ""}${tool ? ` · ${tool}` : ""}${env ? ` · virtualenv ${env}/` : " · no virtualenv"}`);
  const pytest = /pytest/.test(pyproject) || has("pytest.ini") || has("conftest.py") || /pytest/.test(readText(join(root, "tox.ini")));
  const tests = files.filter((file) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(file));
  if (!tests.length && !pytest) return { lines, test: null };
  const usesPytest = pytest || tests.some((file) => /^\s*(import pytest|from pytest)/m.test(readText(join(root, file))));
  const test = usesPytest ? (tool === "uv" ? "uv run pytest" : tool === "poetry" ? "poetry run pytest" : "python -m pytest") : "python -m unittest";
  return { lines, test: `${test}${usesPytest && !tool && !onPath("pytest") ? "  (pytest not on PATH; check it is installed)" : ""}` };
}

function otherTests(has, root) {
  if (has("Cargo.toml")) return "cargo test";
  if (has("go.mod")) return "go test ./...";
  if (/^test:/m.test(readText(join(root, "Makefile")))) return "make test";
  if (has("pom.xml")) return "mvn test";
  if (has("build.gradle") || has("build.gradle.kts")) return "gradle test";
  return null;
}

const versionCommands = {
  Node: [["node", "--version"]], Python: [["python3", "--version"], ["python", "--version"], ["py", "--version"]],
  Rust: [["rustc", "--version"]], Go: [["go", "version"]], Java: [["java", "-version"]],
  "C#": [["dotnet", "--version"]], Ruby: [["ruby", "--version"]], PHP: [["php", "--version"]],
  Kotlin: [["kotlinc", "-version"]], Swift: [["swift", "--version"]], Scala: [["scalac", "-version"]],
  C: [["cc", "--version"], ["clang", "--version"], ["gcc", "--version"]],
  "C++": [["c++", "--version"], ["clang++", "--version"], ["g++", "--version"]],
  Lua: [["lua", "-v"]], PowerShell: [["pwsh", "--version"]], Dart: [["dart", "--version"]],
  Elixir: [["elixirc", "--short-version"]], Zig: [["zig", "version"]],
};

async function languageLine(name, root, signal, onPath) {
  for (const [command, flag] of versionCommands[name] ?? []) {
    if (signal?.aborted || !onPath(command)) continue;
    const result = await run(command, [flag], root, signal);
    const version = result.ok && firstLine(result.stdout.trim() || result.stderr).match(/\bv?\d+(?:\.\d+)+(?:[-+][\w.-]+)?/);
    if (version) {
      const toolchain = ["Rust", "C#", "C", "C++", "Kotlin", "Scala"].includes(name) ? `${command} ` : "";
      return `- ${name} (${toolchain}${version[0]})`;
    }
  }
  if (name === "Node" && process.versions.node) return `- Node (v${process.versions.node}, ARMETIQ runtime)`;
  return versionCommands[name] ? `- ${name} (version unavailable)` : `- ${name}`;
}

async function projectInfo(root, signal) {
  const top = (() => {
    try {
      return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.name !== ".git").map((entry) => entry.name + (entry.isDirectory() ? "/" : ""));
    } catch {
      return null;
    }
  })();
  if (!top) return text(`Not a folder: ${root}`, true);
  const has = (name) => top.includes(name) && !workspacePathProblem(join(root, name));
  const tracked = await git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"], root, signal);
  const files = tracked.ok ? tracked.stdout.split("\0").filter((file) => file && !workspacePathProblem(join(root, file))) : walk(root);
  const counts = new Map();
  for (const file of files) {
    const language = languages[extname(file).toLowerCase()];
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  const node = nodeFacts(root, has, files);
  const onPath = projectPrograms();
  const python = pythonFacts(root, has, files, onPath);
  const tests = [node.test, python.test, otherTests(has, root)].filter(Boolean);
  const detected = new Set([...counts].sort((a, b) => b[1] - a[1]).map(([name]) => name));
  for (const [manifest, language] of [["package.json", "Node"], ["pyproject.toml", "Python"], ["Cargo.toml", "Rust"], ["go.mod", "Go"], ["pom.xml", "Java"], ["Gemfile", "Ruby"]]) {
    if (has(manifest) || files.some((path) => path.endsWith(`/${manifest}`))) detected.add(language);
  }
  if (python.lines.length) detected.add("Python");
  const [languageLines, status] = await Promise.all([
    Promise.all([...detected].map((name) => languageLine(name, root, signal, onPath))),
    tracked.ok ? git(["status", "--porcelain=v1", "--branch"], root, signal) : null,
  ]);
  const gitLine = status?.ok ? (() => {
    const [branch] = cleanStatus(status.stdout).split("\n");
    const changed = status.stdout.split("\n").slice(1).filter(Boolean);
    const untracked = changed.filter((row) => row.startsWith("??")).length;
    return `Git: ${branch.replace(/^Branch /, "branch ")}, ${changed.length - untracked} changed, ${untracked} untracked`;
  })() : "Git: not a repository";
  const lines = [
    `Directory: ${root}`,
    `Files: ${files.length}`,
    languageLines.length ? "Language:" : "Language: none detected",
    ...languageLines,
    ...node.lines,
    ...python.lines,
    `Test command: ${tests.length ? tests.join(" | ") : "none found"}`,
    `On PATH: ${programs.filter(onPath).join(", ") || "none of the usual tools"}`,
    gitLine,
    `Top level: ${list(top, 30)}`,
  ];
  return text(lines.join("\n"));
}

const windows = process.platform === "win32";
const wsl = process.platform === "linux" && /microsoft/i.test(release());
const checkPlatform = windows ? "Windows" : wsl ? "WSL" : ({ darwin: "macOS", linux: "Linux" })[process.platform] ?? process.platform;

function windowsExecutable(program, cwd) {
  // Bun can resolve a bare name such as npm to a shell shim even with shell:false.
  const extensions = /\.(exe|com)$/i.test(program) ? [""] : [".exe", ".com"];
  const dirs = /[\\/:]/.test(program) ? [cwd] : (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of extensions) {
      const file = resolve(cwd, dir.replace(/^"|"$/g, ""), program + ext);
      if (existsSync(file)) return file;
    }
  }
  throw new Error("No native Windows executable found. Use an .exe or .com; for .cmd/.bat wrappers, use command instead.");
}

function runProgram(program, args, cwd, { onData, signal, timeout }) {
  signal?.throwIfAborted();
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2_147_483) throw new Error("Expected a positive timeout in seconds.");
  const npm = windows && /^npm(?:\.cmd)?$/i.test(program) ? programFinder(cwd).npm(args) : undefined;
  const executable = npm?.file ?? (windows ? windowsExecutable(program, cwd) : program);
  // WSL inherits Windows PATH entries whose shims can mistake Linux paths for UNC paths.
  const env = wsl && process.env.PATH !== undefined ? {
    ...process.env, PATH: process.env.PATH.split(delimiter).filter((dir) => !/^\/mnt\/[a-z](\/|$)/i.test(dir)).join(delimiter),
  } : process.env;
  return new Promise((resolve, reject) => {
    const child = spawn(executable, npm?.args ?? args, { cwd, env, shell: false, windowsHide: true,
      detached: !windows, stdio: ["ignore", "pipe", "pipe"] });
    let stopping = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const stop = (error) => {
      if (stopping) return;
      stopping = true;
      cleanup();
      const finish = () => {
        child.stdout.destroy();
        child.stderr.destroy();
        reject(error);
      };
      if (windows && child.pid && process.env.SystemRoot) {
        execFile(join(process.env.SystemRoot, "System32", "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"],
          { windowsHide: true, timeout: 5000 }, (killError) => {
            if (killError) child.kill("SIGKILL");
            finish();
          });
      } else {
        try {
          if (!windows && child.pid) process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch (killError) {
          if (killError?.code !== "ESRCH") child.kill("SIGKILL");
        }
        finish();
      }
    };
    const abort = () => stop(signal.reason);
    const timer = setTimeout(() => stop(new Error(`Timed out after ${timeout} seconds.`)), timeout * 1000);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (error) => {
      if (stopping) return;
      cleanup();
      reject(error);
    });
    child.on("close", (exitCode, signalName) => {
      if (stopping) return;
      cleanup();
      if (signalName) reject(new Error(`Program terminated by ${signalName}.`));
      else resolve({ exitCode });
    });
  });
}

function registerCheck(pi, cwd) {
  const shell = createLocalBashOperations();
  let logs;
  if (process.env.ARMETIQ_STACK_DIRECT === "1") pi.on("session_shutdown", () => {
    if (logs) rmSync(logs, { recursive: true, force: true });
  });
  pi.registerTool({
    name: "check",
    label: "Check",
    description: `Run checks on ${checkPlatform}. For literal arguments pass program and args directly, not a shell wrapper. Returns exit, failures and totals; read the log if clipped.`,
    promptSnippet: "Run checks with literal program arguments or a shell command",
    parameters: Type.Object({
      command: Type.Optional(Type.String({ description: "Shell syntax or wrappers only; omit program/args" })),
      program: Type.Optional(Type.String({ description: windows ? "npm or native .exe/.com name or path" : "Executable name or path" })),
      args: Type.Optional(Type.Array(Type.String(), { description: "Literal argv, no shell quoting" })),
      timeout: Type.Optional(Type.Number({ description: "Seconds; default 300" })),
    }),
    async execute(_id, { command, program, args, timeout }, signal, _onUpdate, ctx) {
      signal?.throwIfAborted();
      if (command === undefined ? !program?.trim() : program !== undefined || args !== undefined) {
        return { ...text("Supply either command, or program with optional args, not both.", true), details: { exit_code: null } };
      }
      const root = ctx?.cwd ?? cwd;
      const chunks = [];
      const started = Date.now();
      let exitCode = null;
      let failure = "";
      try {
        const options = { onData: (data) => chunks.push(Buffer.from(data)), signal, timeout: timeout ?? 300 };
        ({ exitCode } = command === undefined
          ? await runProgram(program, args ?? [], root, options)
          : await shell.exec(command, root, options));
      } catch (error) {
        if (signal?.aborted) throw error;
        failure = error instanceof Error ? error.message : String(error);
      }
      const output = redactTranscriptText(Buffer.concat(chunks).toString("utf8"));
      const { body, clipped } = summarizeRun(output);
      let log = "";
      if (clipped) {
        logs ??= mkdtempSync(join(tmpdir(), "armetiq-check-"));
        log = join(logs, `${randomUUID()}.log`);
        writeFileSync(log, output, { mode: 0o600, flag: "wx" });
      }
      // Before the first commit every file is untracked, so the list would say nothing.
      const committed = (await git(["rev-parse", "--verify", "-q", "HEAD"], root, signal)).ok;
      const status = committed ? await git(["status", "--porcelain=v1"], root, signal) : { ok: false };
      signal?.throwIfAborted();
      const changed = status.ok ? status.stdout.split("\n").filter(Boolean).map((row) => row.slice(3)) : [];
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const head = failure ? `Did not finish after ${seconds} s: ${failure}` : `Exit ${exitCode} · ${exitCode === 0 ? "passed" : "failed"} · ${seconds} s`;
      return {
        ...text([
        head,
        body || "(no output)",
        ...(clipped ? [`[Summary of ${output.length} characters. Full log: ${checkoutLogReference(log)} (grep or read in this checkout)]`] : []),
        ...(status.ok ? [`Changed files: ${changed.length ? list(changed) : "none"}`] : []),
        ].join("\n"), exitCode !== 0 || Boolean(failure)),
        details: { exit_code: exitCode },
      };
    },
  });
}

export function registerWorkspaceTools(pi, cwd) {
  registerGit(pi, cwd);
  registerCheck(pi, cwd);
  registerWaitFor(pi);
  registerProcessStatus(pi);
  pi.registerTool({
    name: "project_info",
    exposure: exposure("project_info"),
    label: "Project info",
    description: "Directory, project languages and available versions, package manager, scripts, test command, installed runners, tools on PATH and git state. Read-only.",
    promptSnippet: "Languages, scripts, test command and installed tools",
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: "Project folder; default ." })),
    }),
    async execute(_id, { path }, signal, _onUpdate, ctx) {
      return projectInfo(resolve(ctx?.cwd ?? cwd, path ?? "."), signal);
    },
  });
}
