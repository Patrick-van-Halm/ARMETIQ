import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("./target/debug/armetiq-sandboxed.exe", import.meta.url));
const preload = fileURLToPath(new URL("./child-process.mjs", import.meta.url));
const skip = process.platform !== "win32";

async function runInAppContainer(t, script, nativeHelper) {
  const directory = await mkdtemp(join(tmpdir(), "armetiq-sandbox-pipes-"));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 10 }));
  const root = join(directory, "attempt root");
  const scratch = join(root, "scratch");
  const executable = join(root, "node.exe");
  const imported = join(root, "child-process.mjs");
  const probe = join(root, "probe.mjs");
  const helper = join(root, "armetiq.exe");
  const sibling = join(dirname(root), "outside.txt");
  await mkdir(scratch, { recursive: true });
  await copyFile(process.execPath, executable);
  await copyFile(preload, imported);
  if (nativeHelper) await copyFile(nativeHelper, helper);
  await writeFile(probe, `
    import assert from "node:assert/strict";
    import childProcess, { exec, execFile, execFileSync, spawn, spawnSync } from "node:child_process";
    import { promisify } from "node:util";
    import { once } from "node:events";
    import { readdirSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { createRequire } from "node:module";
    const [executable, scratch, sibling, helper] = process.argv.slice(2);
    
    ${script}
    assert.deepEqual(readdirSync(scratch), []);
  `);
  await writeFile(sibling, "private");
  const result = spawnSync(runner, [root, executable, "--preserve-symlinks", "--preserve-symlinks-main", "--import", "./child-process.mjs", probe, executable, scratch, sibling, helper], {
    cwd: root,
    env: {
      SystemRoot: process.env.SystemRoot,
      USERPROFILE: root,
      LOCALAPPDATA: root,
      APPDATA: root,
      TEMP: root,
      TMP: root,
      PATH: root,
      ARMETIQ_SANDBOX_STDIO_DIR: scratch,
    },
    encoding: "utf8",
    windowsHide: true,
    timeout: 15_000,
  });
  assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
}

test("nested console launches stay hidden even when the caller requests a window", { skip }, async t => {
  await runInAppContainer(t, `
    const launch = childProcess.ChildProcess.prototype.spawn;
    let checked = 0;
    childProcess.ChildProcess.prototype.spawn = function(options) {
      assert.equal(options.windowsHide, true);
      checked++;
      return launch.call(this, options);
    };
    const child = spawn(executable, ['-v'], { windowsHide: false, stdio: 'ignore' });
    assert.equal((await once(child, 'close'))[0], 0);
    assert.equal(checked, 1);
  `);
});

test("async nested output is streamed inside the job, with normal child close and timeout", { skip, timeout: 20_000 }, async (t) => {
  await runInAppContainer(t, `
    assert.equal(spawn, childProcess.spawn);
    assert.equal(spawn, createRequire(import.meta.url)("node:child_process").spawn);
    const script = \`
      const fs = require('node:fs');
      try { fs.readFileSync(process.argv[1]); process.exit(23); }
      catch (error) { if (!['EPERM', 'EACCES'].includes(error.code)) throw error; }
      process.stdout.write(Buffer.from([0, 0x80, 0xff]));
      process.stderr.write('diagnostic');
      const wait = setInterval(() => {
        if (!fs.existsSync(process.argv[2])) return;
        clearInterval(wait);
        process.stdout.write(Buffer.alloc(256 * 1024, 97));
        process.exitCode = 37;
      }, 20);
    \`;
    const release = join(process.cwd(), 'release');
    const child = spawn(executable, ['-e', script, sibling, release], {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000,
    });
    const closed = once(child, 'close');
    const bytes = [];
    child.stdout.on('data', chunk => bytes.push(chunk));
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    await once(child.stdout, 'data');
    assert.equal(child.exitCode, null, 'stdout must reach the parent before exit');
    writeFileSync(release, 'received');
    assert.deepEqual(await closed, [37, null]);
    assert.deepEqual(Buffer.concat(bytes), Buffer.concat([Buffer.from([0, 0x80, 0xff]), Buffer.alloc(256 * 1024, 97)]));
    assert.equal(stderr, 'diagnostic');
    assert.throws(() => spawn(executable), { code: 'ERR_ARMETIQ_SANDBOX_STDIO' });
    assert.throws(() => exec(executable), { code: 'ERR_ARMETIQ_SANDBOX_STDIO' });
    const stalled = spawn(executable, ['-e', 'setInterval(() => {}, 1e4)'], {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 150,
    });
    assert.deepEqual(await once(stalled, 'close'), [null, 'SIGTERM']);
  `);
});

test("sync nested output preserves input, status, capture limits, timeout and spawn error", { skip, timeout: 20_000 }, async (t) => {
  await runInAppContainer(t, `
    const input = Buffer.from([0, 0x80, 0xff, 13, 10]);
    const echoed = spawnSync(executable, ['-e', \`
      process.stdout.write(require('node:fs').readFileSync(0));
      process.stderr.write('diagnostic');
      process.exitCode = 37;
    \`], { input });
    assert.equal(echoed.error, undefined);
    assert.equal(echoed.status, 37);
    assert.deepEqual(echoed.stdout, input);
    assert.equal(echoed.stderr.toString(), 'diagnostic');
    assert.deepEqual(echoed.output, [null, input, Buffer.from('diagnostic')]);
    const limited = spawnSync(executable, ['-e', 'process.stdout.write("long output")'], { maxBuffer: 4, encoding: 'utf8' });
    assert.equal(limited.error?.code, 'ENOBUFS');
    assert.equal(limited.stdout, 'long');
    const stalled = spawnSync(executable, ['-e', 'setInterval(() => {}, 1e4)'], { timeout: 150 });
    assert.equal(stalled.error?.code, 'ETIMEDOUT');
    assert.equal(spawnSync(executable + '.missing').error?.code, 'ENOENT');
  `);
});

test("execFile uses sandboxed capture for callback and promisified callers", { skip, timeout: 20_000 }, async (t) => {
  await runInAppContainer(t, `
    const run = promisify(execFile);
    const reading = run(executable, ['-e', 'console.log("out"); console.error("err");']);
    assert.ok(reading.child.pid);
    assert.deepEqual(await reading, { stdout: 'out\\n', stderr: 'err\\n' });
    const failed = await new Promise(resolve => {
      execFile(executable, ['-e', 'process.stdout.write(Buffer.from([0, 0xff])); process.exitCode = 37;'],
        { encoding: 'buffer' }, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
    });
    assert.equal(failed.error.code, 37);
    assert.deepEqual(failed.stdout, Buffer.from([0, 0xff]));
    assert.equal(failed.stderr.length, 0);
    await assert.rejects(run(executable + '.missing'), { code: 'ENOENT' });
    await assert.rejects(run(executable, ['-e', 'console.log("over limit")'], { maxBuffer: 4 }),
      { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout: 'over' });
    await assert.rejects(run(executable, ['-e', 'setInterval(() => {}, 1e4)'], { timeout: 300 }),
      { killed: true, signal: 'SIGTERM' });
    assert.throws(() => execFile(executable, [], { shell: true }), { code: 'ERR_ARMETIQ_SANDBOX_STDIO' });
    assert.equal(execFileSync(executable, ['-e', 'process.stdout.write("ok")'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    }), 'ok');
    assert.throws(() => execFileSync(executable, ['-e', 'process.exitCode = 37']), { status: 37 });
  `);
});

test("Git discovery stops inside the attempt and still finds nested repositories", { skip }, async (t) => {
  const git = join(process.env.ProgramFiles, "Git/mingw64/bin/git.exe");
  await runInAppContainer(t, `
    const git = ${JSON.stringify(git)};
    const { mkdirSync } = await import("node:fs");
    mkdirSync("project/client", { recursive: true });
    const options = { cwd: "project/client", env: { SystemRoot: process.env.SystemRoot } };
    await assert.rejects(promisify(execFile)(git, ["grep", "--untracked", "fetch"], options), /not a git repository/i);
    mkdirSync("project/.git/objects", { recursive: true });
    mkdirSync("project/.git/refs");
    writeFileSync("project/.git/HEAD", "ref: refs/heads/main\\n");
    assert.equal(execFileSync(git, ["rev-parse", "--show-prefix"], options).toString().trim(), "client/");
  `);
});

test("Git snapshot batches receive all object IDs before EOF", { skip, timeout: 25_000 }, async (t) => {
  const git = join(process.env.ProgramFiles, "Git/mingw64/bin/git.exe");
  await runInAppContainer(t, `
    const git = ${JSON.stringify(git)};
    const { mkdirSync } = await import("node:fs");
    mkdirSync(".git/objects", { recursive: true });
    mkdirSync(".git/refs");
    writeFileSync(".git/HEAD", "ref: refs/heads/main\\n");
    const data = Buffer.from([0, 0xff, 10]);
    const id = execFileSync(git, ["hash-object", "-w", "--stdin"], { input: data }).toString().trim();
    const batch = flag => new Promise((resolve, reject) => {
      const child = execFile(git, ["-c", "core.fsmonitor=false", "cat-file", flag], { encoding: "buffer", timeout: 5000 },
        (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin.on("error", reject);
      child.stdin.write(id + "\\n");
      child.stdin.end(id + "\\n");
    });
    assert.equal((await batch("--batch-check=%(objectname) %(objectsize)")).toString(), (id + " 3\\n").repeat(2));
    const blob = Buffer.concat([Buffer.from(id + " blob 3\\n"), data, Buffer.from("\\n")]);
    assert.deepEqual(await batch("--batch"), Buffer.concat([blob, blob]));
  `);
});

test("native graph and stack helpers get one complete JSON request before EOF", {
  skip: skip || !process.env.ARMETIQ_VAULT_EXE, timeout: 25_000,
}, async (t) => {
  await runInAppContainer(t, `
    const request = (flag, body) => new Promise((resolve, reject) => {
      const child = execFile(helper, [flag], {
        env: { ...process.env, ARMETIQ_STACK_TRUST_DIR: scratch }, timeout: 5000,
      }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout)));
      child.stdin.on('error', reject);
      const json = JSON.stringify(body);
      child.stdin.write(json.slice(0, 4));
      child.stdin.end(json.slice(4));
    });
    assert.deepEqual(await request('--armetiq-code-graph', { cwd: 'relative' }), {
      error: 'Session checkout and SSH trust paths must be absolute.',
    });
    assert.deepEqual(await request('--stack-tool', { action: 'checkout', member: { path: 'relative', target: { kind: 'local' } } }), {
      text: 'Choose an absolute repository folder.', isError: true,
    });
  `, process.env.ARMETIQ_VAULT_EXE);
});
