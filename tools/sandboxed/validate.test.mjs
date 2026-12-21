import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("./target/debug/armetiq-sandboxed.exe", import.meta.url));
const skip = process.platform !== "win32";

async function attempt(t) {
  const parent = await mkdtemp(join(tmpdir(), "armetiq-validate-"));
  const root = join(parent, "attempt with spaces");
  t.after(async () => {
    const end = Date.now() + 5000;
    for (;;) {
      try {
        await rm(parent, { recursive: true, force: true });
        return;
      } catch (error) {
        if (Date.now() >= end || !["EPERM", "EBUSY", "ENOTEMPTY"].includes(error.code)) throw error;
        await sleep(50);
      }
    }
  });
  await mkdir(root);
  return { parent, root };
}

function validate(path, cwd) {
  return spawnSync(runner, ["--validate", path], { cwd, encoding: "utf8", windowsHide: true, timeout: 5000 });
}

test("post-run validation accepts ordinary files and refuses links at or below the root", { skip, timeout: 15_000 }, async (t) => {
  const { parent, root } = await attempt(t);
  const nested = join(root, "nested");
  await mkdir(nested);
  await writeFile(join(nested, "ordinary.txt"), "valid grade input");
  const valid = validate(root, parent);
  assert.equal(valid.status, 0, String(valid.error ?? valid.stderr));
  assert.equal(valid.stdout, "");
  const outside = join(parent, "outside.txt");
  await writeFile(outside, "private");
  const hardlink = join(nested, "hardlink.txt");
  await link(outside, hardlink);
  const fileLink = validate(root, parent);
  assert.equal(fileLink.status, 125);
  assert.match(fileLink.stderr, /multiply linked file/);
  await rm(hardlink);
  await symlink(parent, join(nested, "junction"), "junction");
  const nestedJunction = validate(root, parent);
  assert.equal(nestedJunction.status, 125);
  assert.match(nestedJunction.stderr, /reparse point/);
  const alias = join(parent, "alias");
  await symlink(root, alias, "junction");
  assert.match(validate(alias, parent).stderr, /reparse points are not allowed/);
  assert.match(validate("attempt with spaces", parent).stderr, /absolute local drive paths/);
  assert.match(validate(parse(root).root, parent).stderr, /below the drive root/);
});

test("normal exit preserves status and leaves no detached job member for grading", { skip, timeout: 15_000 }, async (t) => {
  const { root } = await attempt(t);
  const executable = join(root, "node.exe");
  await copyFile(process.execPath, executable);
  const worker = `
    const { spawn } = require('node:child_process');
    const fs = require('node:fs');
    const child = spawn(process.execPath, ['-e',
      'require("node:fs").writeFileSync("ready", String(process.pid)); setInterval(() => {}, 1e4)'
    ], { detached: true, stdio: 'ignore' });
    child.on('error', (error) => { throw error; });
    child.unref();
    const ready = setInterval(() => {
      if (!fs.existsSync('ready') || !fs.readFileSync('ready', 'utf8')) return;
      process.kill(child.pid, 0);
      clearInterval(ready);
      console.log(child.pid);
      process.exitCode = 37;
    }, 20);
  `;
  const result = spawnSync(runner, [root, executable, "-e", worker], {
    cwd: root,
    encoding: "utf8",
    env: { SystemRoot: process.env.SystemRoot, USERPROFILE: root, LOCALAPPDATA: root },
    windowsHide: true,
    timeout: 10_000,
  });
  assert.equal(result.status, 37, String(result.error ?? result.stderr));
  assert.match(result.stdout.trim(), /^\d+$/);
  assert.throws(() => process.kill(Number(result.stdout.trim()), 0), { code: "ESRCH" });
  assert.equal(validate(root, tmpdir()).status, 0);
});
