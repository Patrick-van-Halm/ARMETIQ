import { copyFile, mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanEnvironment, runner } from "./sandbox-runtime.mjs";

// Stage outside the model's attempt root. Only the submitted data is copied back in.
export async function withGradeSandbox(grade) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-grade-"));
  try {
    await mkdir(join(root, "profile"));
    return await grade(root);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10 });
  }
}

export function gradeCommand(root, executable, args, env) {
  const clean = cleanEnvironment(root);
  clean.PATH = [join(root, "bin"), join(root, "runtime"), join(clean.SystemRoot, "System32")].join(";");
  return { command: runner, args: [root, executable, ...args], env: { ...clean, NODE_V8_COVERAGE: undefined, ...env } };
}

// Conda Tcl 8.6 exits with STATUS_INVALID_HANDLE after writing to an inherited
// libuv pipe in AppContainer. Regular files preserve the exit code and bytes.
export async function withGradeStreams(input, maxBuffer, run) {
  const dir = await mkdtemp(join(tmpdir(), "armetiq-grade-streams-"));
  const files = [];
  try {
    const stdin = join(dir, "stdin");
    await writeFile(stdin, input);
    files.push(await open(stdin, "r"));
    files.push(await open(join(dir, "stdout"), "wx+"));
    files.push(await open(join(dir, "stderr"), "wx+"));
    const result = run(files.map(file => file.fd));
    const output = async file => {
      const buffer = Buffer.alloc(maxBuffer + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return bytesRead > maxBuffer ? null : buffer.toString("utf8", 0, bytesRead);
    };
    const [stdout, stderr] = await Promise.all(files.slice(1).map(output));
    return { status: stdout === null || stderr === null ? null : result.status, stdout, stderr };
  } finally {
    try {
      await Promise.all(files.map(file => file.close()));
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10 });
    }
  }
}

export async function stageGradeNode(root) {
  const bin = join(root, "bin");
  await mkdir(bin);
  const executable = join(bin, "node.exe");
  await Promise.all([
    copyFile(process.execPath, executable),
    copyFile(new URL("./fixtures/native-paths.mjs", import.meta.url), join(bin, "native-paths.mjs")),
  ]);
  return { executable, args: ["--preserve-symlinks", "--preserve-symlinks-main", "--import", "../bin/native-paths.mjs"] };
}
