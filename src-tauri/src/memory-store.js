import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const scopes = ["global", "project", "shared"];
const noteName = /^[a-f0-9]{64}\.md$/;
const revisionPattern = /^[a-f0-9]{64}$/;
const lockName = ".memory-write.lock";
const noteLimit = 256;
const fileLimit = 4096; // JSON quoting can expand the bounded front matter.
const hash = (value) => createHash("sha256").update(value).digest("hex");
const filename = (title) => `${hash(title)}.md`;
// Keep quoted or inline-code titles literal; cosmetic normalization must not change a code example.
const identity = (title) => /["'`]/.test(title) ? title : title.normalize("NFC").replace(/\p{Zs}+/gu, " ");
const publicRecord = ({ scope, title, cue, body }) => ({ scope, title, cue, body });

async function info(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

async function gitPath(cwd, option) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  try {
    const { stdout } = await exec("git", ["rev-parse", "--path-format=absolute", option], {
      cwd,
      env: { ...env, GIT_DISCOVERY_ACROSS_FILESYSTEM: "1" },
      timeout: 3000,
      maxBuffer: 16_384,
      windowsHide: true,
    });
    const path = stdout.replace(/\r?\n$/, "");
    if (isAbsolute(path)) return await realpath(path);
  } catch {
    // Git is optional; non-repositories use their canonical working directory.
  }
  return undefined;
}

class UnsafeMemoryPath extends Error {}

async function isGitPath(dir) {
  return basename(dir).toLowerCase() === ".git" || await info(join(dir, ".git")) ||
    (await info(join(dir, "HEAD")) && (await info(join(dir, "objects")) || await info(join(dir, "commondir"))));
}

async function assertOutsideGit(path) {
  // Check physical ancestors even when Git is unavailable, refuses an unsafe repo, or
  // the user has configured discovery to stop before the repository's root.
  for (let dir = path; ; dir = dirname(dir)) {
    if (await isGitPath(dir)) throw new UnsafeMemoryPath("Private memory storage must be outside Git repositories.");
    if (dirname(dir) === dir) break;
  }
}

async function checkedDir(path, create, isPrivate) {
  if (create) {
    try {
      await mkdir(path, { mode: isPrivate ? 0o700 : 0o755 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  const stat = await info(path);
  if (!stat) return undefined;
  if (!stat.isDirectory() || (isPrivate && process.platform !== "win32" && (stat.mode & 0o077) !== 0) ||
    await realpath(path) !== path) {
    throw new UnsafeMemoryPath("Memory storage requires a safe, non-linked directory.");
  }
  return path;
}

async function storageRoot(dataDir) {
  if (typeof dataDir !== "string" || !isAbsolute(dataDir)) {
    throw new Error("Memory storage requires an absolute app data path.");
  }
  let ancestor = resolve(dataDir);
  const missing = [];
  while (!(await info(ancestor))) {
    missing.unshift(basename(ancestor));
    ancestor = dirname(ancestor);
  }
  let path = await realpath(ancestor);
  if (!(await lstat(path)).isDirectory()) throw new Error("The app data path is not a directory.");
  await assertOutsideGit(join(path, ...missing));
  for (const part of missing) {
    path = await checkedDir(join(path, part), true, true);
    if (!path) throw new Error("Memory storage directory disappeared.");
  }
  return path;
}

function scopeName(scope) {
  if (!scopes.includes(scope)) throw new Error('Memory scope must be "global", "project", or "shared".');
}

function validateText(value, field, limit, singleLine = false) {
  if (typeof value !== "string" || Buffer.byteLength(value) > limit ||
    !value.trim() || !value.isWellFormed() ||
    (singleLine ? /[\p{Cc}\u2028\u2029]/u : /[^\P{Cc}\t\r\n]/u).test(value)) {
    throw new Error(`Memory ${field} must be ${singleLine ? "one non-empty line" : "non-empty Markdown"} (up to ${limit} UTF-8 bytes).`);
  }
  return singleLine ? value.trim() : value;
}

// Catch common credential formats and concrete home paths; these checks do not decide audience or guarantee secrecy.
const credential = /-----BEGIN [^-]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/-]{12,}|\b(?:password|api[_ -]?key|access[_ -]?token)["']?\s*[:=]\s*["']?[^\s"'<>]{6,}|\b(?:gh[pousr]_|sk-(?:proj-)?)[\w-]{16,}/i;
const personalPath = /(?<![\w./\\-])(?:file:\/\/)?(?:[a-z]:[\\/](?:users|documents and settings)[\\/]|\/(?:home|Users)\/)[^\s/\\<>$%"'`()[\]{}]+/i;

function validateContent(scope, title, cue, body) {
  const text = `${title}\n${cue}\n${body}`;
  if (credential.test(text)) throw new Error("Remove credentials before saving any memory.");
  if (scope === "shared" && personalPath.test(text)) {
    throw new Error("Use a repository-relative path or save a machine-specific lesson privately.");
  }
}

function memoryTitle(value) {
  const title = validateText(value, "title", 100, true);
  if (title.split(/[\\/]/).some((part) => part === "." || part === "..")) {
    throw new Error("Memory titles must not contain path traversal components.");
  }
  return title;
}

function regularFile(stat, scope) {
  return stat?.isFile() && stat.nlink === 1 &&
    (scope === "shared" || process.platform === "win32" || (stat.mode & 0o077) === 0);
}

async function readNote(path, scope, name) {
  const before = await info(path);
  if (!regularFile(before, scope) || before.size > fileLimit) return undefined;
  let file;
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ELOOP") return undefined;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!regularFile(stat, scope) || stat.ino !== before.ino || stat.dev !== before.dev) return undefined;
    const buffer = Buffer.alloc(fileLimit + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > fileLimit) return undefined;
    try {
      const bytes = buffer.subarray(0, size);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const match = /^---\r?\ntitle: ([^\r\n]+)\r?\ncue: ([^\r\n]+)\r?\n(?:revision: [0-9a-f-]{36}\r?\n)?---\r?\n([\s\S]*)$/.exec(text);
      if (!match) return undefined;
      const title = memoryTitle(JSON.parse(match[1]));
      if (filename(title) !== name) return undefined;
      const cue = validateText(JSON.parse(match[2]), "cue", 240, true);
      const body = validateText(match[3], "body", 720);
      validateContent(scope, title, cue, body);
      const revision = createHash("sha256").update(path).update("\0").update(bytes).digest("hex");
      return { scope, title, cue, body, revision };
    } catch {
      return undefined; // Skip invalid records, including imported notes that fail the content checks.
    }
  } finally {
    await file.close();
  }
}

async function noteNames(dir) {
  const names = [];
  let scanned = 0;
  for await (const entry of await opendir(dir)) {
    if (noteName.test(entry.name)) names.push(entry.name);
    if (++scanned > noteLimit * 4) {
      throw new Error("Memory storage contains too many files.");
    }
  }
  return names;
}

async function readScope(dir, scope) {
  const names = await noteNames(dir);
  const notes = [];
  for (const name of names) {
    const note = await readNote(join(dir, name), scope, name);
    if (note) notes.push(note);
  }
  return { notes, count: names.length };
}

function findTitle(notes, title) {
  const matches = notes.filter((note) => identity(note.title) === identity(title));
  if (matches.length > 1) throw new Error("Multiple memories match this title. Resolve the duplicate files before editing.");
  return matches[0];
}

function checkRevision(note, expected) {
  if (expected !== undefined && (typeof expected !== "string" || !revisionPattern.test(expected))) {
    throw new Error("Use a revision returned by memory inspection.");
  }
  if (note && expected === undefined) throw new Error("Inspect this memory before changing or forgetting it.");
  if (note?.revision !== expected) throw new Error("Memory changed or was removed. Inspect it again before editing.");
}

async function checkTarget(path, scope, revision) {
  if (revision !== undefined) {
    const current = await readNote(path, scope, basename(path));
    if (current?.revision !== revision) throw new Error("Memory changed or is invalid. Inspect it again before editing.");
  } else if (await info(path)) {
    throw new Error("A file already occupies this memory path. Review it before editing.");
  }
}

async function withScopeLock(dir, verifyDirectory, mutate) {
  const path = join(dir, lockName);
  const deadline = performance.now() + 2500;
  let lock;
  while (!lock) {
    if (await verifyDirectory() !== dir) throw new Error("Memory storage directory disappeared.");
    try {
      lock = await open(path, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (performance.now() >= deadline) {
        throw new Error(`Memory scope is locked. Retry; if the lock persists, stop all memory writers before removing ${path}.`);
      }
      await delay(40);
    }
  }
  let owned;
  try {
    owned = await lock.stat();
    return await mutate();
  } finally {
    await lock.close();
    if (owned && await verifyDirectory() === dir) {
      const current = await info(path);
      if (current?.ino === owned.ino && current.dev === owned.dev) await unlink(path);
    }
  }
}

async function replaceNote(temp, path, verifyDirectory) {
  for (let attempt = 0; ; attempt++) {
    if (!await verifyDirectory()) throw new Error("Memory storage directory disappeared.");
    try {
      await rename(temp, path);
      return;
    } catch (error) {
      // Concurrent opens or replacements can briefly deny rename on Windows.
      if (process.platform !== "win32" || attempt >= 5 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      await delay(10 * 2 ** attempt);
    }
  }
}

async function writeNote(dir, path, { scope, title, cue, body }, revision, verifyDirectory) {
  const temp = join(dir, `${randomUUID()}.tmp`);
  const file = await open(temp, "wx", scope === "shared" ? 0o644 : 0o600);
  try {
    try {
      // A fresh revision distinguishes a real update from delete-and-recreate or change-and-revert.
      await file.writeFile(`---\ntitle: ${JSON.stringify(title)}\ncue: ${JSON.stringify(cue)}\nrevision: ${randomUUID()}\n---\n${body}`);
      await file.sync();
    } finally {
      await file.close();
    }
    await replaceNote(temp, path, async () => {
      if (await verifyDirectory() !== dir) return false;
      await checkTarget(path, scope, revision);
      return true;
    });
  } finally {
    await verifyDirectory().then((current) => current === dir && unlink(temp)).catch(() => undefined);
  }
}

async function sharedDirectory(workDir, gitRoot, create) {
  const worktree = gitRoot ?? workDir;
  const fromRoot = relative(worktree, workDir);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new UnsafeMemoryPath("The Git worktree root is outside the workspace checkout.");
  }
  if (!await checkedDir(worktree, false, false)) return undefined;
  if (!gitRoot) {
    try {
      await assertOutsideGit(worktree);
    } catch (error) {
      if (!(error instanceof UnsafeMemoryPath)) throw error;
      throw new UnsafeMemoryPath("Could not find a Git worktree root for shared memories.");
    }
  }
  const settings = await checkedDir(join(worktree, ".armetiq"), create, false);
  if (!settings) return undefined;
  if (await isGitPath(settings)) throw new UnsafeMemoryPath("Shared memory storage cannot contain Git metadata.");
  const dir = await checkedDir(join(settings, "memories"), create, false);
  if (dir && await isGitPath(dir)) throw new UnsafeMemoryPath("Shared memory storage cannot contain Git metadata.");
  return dir;
}

async function scopeDirectories(dataDir, cwd) {
  const workDir = await realpath(cwd);
  if (!(await lstat(workDir)).isDirectory()) throw new Error("The workspace is not a directory.");
  const [commonDir, worktree] = await Promise.all([
    gitPath(workDir, "--git-common-dir"),
    gitPath(workDir, "--show-toplevel"),
  ]);
  const project = hash(commonDir ?? workDir);
  const root = await storageRoot(dataDir);

  return async function directory(scope, create = false) {
    scopeName(scope);
    if (scope === "shared") return sharedDirectory(workDir, worktree, create);
    const dir = scope === "global" ? join(root, scope) : join(root, "projects", project);
    if (!await checkedDir(root, false, false)) return undefined;
    await assertOutsideGit(dir);
    if (scope === "project" && !await checkedDir(dirname(dir), create, true)) return undefined;
    return checkedDir(dir, create, true);
  };
}

export async function openMemoryStore(dataDir, cwd) {
  const directory = await scopeDirectories(dataDir, cwd);
  const inspected = new Map();
  const lookupKey = (scope, title) => `${scope}:${identity(title)}`;
  const expectation = (scope, title, revision) => revision === undefined ? inspected.get(lookupKey(scope, title)) : revision;

  return {
    async list(selected) {
      const notes = [];
      for (const scope of selected ? [selected] : scopes) {
        let dir;
        try {
          dir = await directory(scope);
        } catch (error) {
          if (scope !== "shared" || !(error instanceof UnsafeMemoryPath)) throw error;
        }
        if (!dir) continue;
        const snapshot = await readScope(dir, scope);
        notes.push(...snapshot.notes.map(publicRecord));
      }
      return notes.sort((a, b) => a.scope.localeCompare(b.scope) || a.title.localeCompare(b.title));
    },
    async inspect(scope, title) {
      title = memoryTitle(title);
      const key = lookupKey(scope, title);
      inspected.delete(key);
      const dir = await directory(scope);
      const note = dir && findTitle((await readScope(dir, scope)).notes, title);
      if (note) inspected.set(key, note.revision);
      return note;
    },
    async save(scope, title, cue, body, expectedRevision) {
      title = memoryTitle(title);
      cue = validateText(cue, "cue", 240, true);
      body = validateText(body, "body", 720);
      validateContent(scope, title, cue, body);
      const expected = expectation(scope, title, expectedRevision);
      const dir = await directory(scope, true);
      if (!dir) throw new Error("Memory storage directory disappeared.");
      const verifyDirectory = () => directory(scope);
      return withScopeLock(dir, verifyDirectory, async () => {
        const { notes, count } = await readScope(dir, scope);
        const note = findTitle(notes, title);
        const path = join(dir, filename(note?.title ?? title));
        if (note?.title !== title) await checkTarget(join(dir, filename(title)), scope);
        if (note?.cue === cue && note.body === body) return publicRecord(note);
        const overlaps = notes.find((other) => other !== note && (identity(other.cue) === identity(cue) || other.body === body));
        if (overlaps) throw new Error(`A memory with the same cue or body already exists as ${JSON.stringify(overlaps.title)}. Inspect it before editing.`);
        checkRevision(note, expected);
        if (!note && count >= noteLimit) throw new Error("Memory scope is full.");
        const record = { scope, title: note?.title ?? title, cue, body };
        await writeNote(dir, path, record, note?.revision, verifyDirectory);
        return record;
      });
    },
    async forget(scope, title, expectedRevision) {
      title = memoryTitle(title);
      const expected = expectation(scope, title, expectedRevision);
      const dir = await directory(scope);
      if (!dir) {
        checkRevision(undefined, expected);
        return false;
      }
      return withScopeLock(dir, () => directory(scope), async () => {
        const note = findTitle((await readScope(dir, scope)).notes, title);
        if (note?.title !== title) await checkTarget(join(dir, filename(title)), scope);
        checkRevision(note, expected);
        if (!note) return false;
        const path = join(dir, filename(note.title));
        await checkTarget(path, scope, expected);
        await unlink(path);
        return true;
      });
    },
  };
}
