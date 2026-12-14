import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { workspacePathProblem } from "./code-navigation.js";

// Local hints only: never store source text, grant access, or claim authorship from a timestamp.
const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
async function editStamp(cwd, path, save) {
  const dir = process.env.ARMETIQ_PROCESS_OWNERS_DIR;
  const session = process.env.ARMETIQ_CONVERSATION_ID ?? basename(process.env.ARMETIQ_SESSION_DIR ?? "");
  if (!dir || !isAbsolute(dir) || !sessionId.test(session) || typeof path !== "string") return;
  const file = resolve(cwd, path.replace(/^@/, ""));
  const local = relative(cwd, file);
  if (!local || local.startsWith("..") || isAbsolute(local) || workspacePathProblem(file)) return;
  const info = await lstat(file, { bigint: true });
  if (!info.isFile()) return;
  const key = createHash("sha256").update(process.platform === "win32" ? file.toLowerCase() : file).digest("hex");
  const marker = join(dir, `edit-${key}`);
  const version = `${info.mtimeNs}:${info.size}`;
  if (save) {
    const tmp = join(dir, randomUUID());
    try {
      await writeFile(tmp, `${version} ${session}`, { mode: 0o600, flag: "wx" });
      await rename(tmp, marker);
    } finally {
      await rm(tmp, { force: true });
    }
  } else {
    const meta = await lstat(marker);
    if (!meta.isFile() || meta.size > 128) return;
    const [stamp, owner] = (await readFile(marker, "utf8")).split(" ");
    if (version === stamp && owner !== session && sessionId.test(owner)) return `${path} (#${owner})`;
  }
}

export async function noteEdits(cwd, input) {
  const paths = new Set(input.edits?.map((edit) => edit.path ?? input.path) ?? [input.path]);
  await Promise.all([...paths].map((path) => editStamp(cwd, path, true).catch(() => undefined)));
}

export async function otherSessionEdits(cwd, porcelain) {
  if (!process.env.ARMETIQ_PROCESS_OWNERS_DIR) return "";
  const paths = porcelain.split("\n").filter((row) => row && !row.startsWith("## ") && !row.startsWith("?? "))
    .map((row) => row.slice(3)).filter((path) => !path.startsWith('"') && !path.includes(" -> "));
  const hits = [];
  for (let i = 0; i < paths.length; i += 16) {
    const chunk = await Promise.all(paths.slice(i, i + 16).map((path) => editStamp(cwd, path, false).catch(() => undefined)));
    hits.push(...chunk.filter(Boolean));
  }
  return hits.length ? `\nReview before committing: matching edits from other sessions: ${hits.slice(0, 10).join(", ")}${hits.length > 10 ? ` (+${hits.length - 10} more)` : ""}` : "";
}

const languageFiles = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const maxFiles = 25;
const maxShown = 20;
const maxTracked = 20_000;

const keyOf = ({ file, code, text }) => `${file}\n${code}\n${text}`;
const reason = (error) => (error instanceof Error ? error.message : "unknown error");

// Line numbers shift after an edit, so errors are compared by file, code, and message.
export function newDiagnostics(before, after) {
  const remaining = new Map();
  for (const entry of before) remaining.set(keyOf(entry), (remaining.get(keyOf(entry)) ?? 0) + 1);
  return after.filter((entry) => {
    const count = remaining.get(keyOf(entry)) ?? 0;
    if (count) remaining.set(keyOf(entry), count - 1);
    return !count;
  });
}

export class MutationChecker {
  baselines = new Map();
  snapshots = new Map();
  tail = Promise.resolve();

  constructor(navigator, cwd) {
    this.navigator = navigator;
    this.cwd = cwd;
  }

  supported(path) {
    if (typeof path !== "string") return false;
    const file = resolve(this.cwd, path.replace(/^@/, ""));
    const inside = relative(this.cwd, file);
    return languageFiles.has(extname(file).toLowerCase()) && !inside.startsWith("..") && !isAbsolute(inside) &&
      !/(^|[\\/])node_modules[\\/]/.test(inside) && !workspacePathProblem(file);
  }

  // The TypeScript server answers in order, so one check must finish before the next starts.
  queue(task) {
    const run = this.tail.then(task, task);
    this.tail = run.catch(() => {});
    return run;
  }

  async collect(files, signal) {
    const rows = [];
    for (const file of files) {
      if (existsSync(file)) rows.push(...await this.navigator.diagnostics(file, signal));
    }
    return rows;
  }

  async scope(path, signal) {
    const file = this.navigator.file(path);
    if (!existsSync(file)) return [];
    return [file, ...await this.navigator.importers(file, signal)];
  }

  before(id, path, signal) {
    const baseline = this.queue(async () => {
      const files = (await this.scope(path, signal)).slice(0, maxFiles);
      return { files, rows: await this.collect(files, signal) };
    }).catch(() => null);
    this.baselines.set(id, baseline);
    return baseline;
  }

  forget(id) {
    this.baselines.delete(id);
    this.snapshots.delete(id);
  }

  async after(id, path, signal) {
    const baseline = await this.baselines.get(id);
    this.baselines.delete(id);
    try {
      return await this.queue(async () => {
        const now = await this.scope(path, signal);
        const all = [...new Set([...now, ...(baseline?.files ?? [])])];
        const files = all.slice(0, maxFiles);
        const rows = await this.collect(files, signal);
        const found = baseline ? newDiagnostics(baseline.rows, rows) : rows;
        const skipped = all.length - files.length;
        return this.format(found, files.length, baseline ? "new " : "", skipped);
      });
    } catch (error) {
      return `[LSP check failed: ${reason(error)}. Change not verified.]`;
    }
  }

  tracked() {
    return new Promise((done) => {
      execFile("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
        cwd: this.cwd, maxBuffer: 32 * 1024 * 1024, timeout: 5_000, windowsHide: true,
      }, (error, stdout) => {
        if (error) return done(null);
        const files = stdout.split("\0").filter((file) => file && this.supported(file));
        done(files.length > maxTracked ? null : files);
      });
    });
  }

  async stamp(files) {
    const stamps = new Map();
    const batchSize = 64;
    for (let i = 0; i < files.length; i += batchSize) {
      const batch = files.slice(i, i + batchSize);
      const metadata = await Promise.all(batch.map((file) => stat(join(this.cwd, file)).catch((error) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      })));
      metadata.forEach((entry, index) => {
        if (entry) stamps.set(batch[index], `${entry.mtimeMs}:${entry.size}`);
      });
    }
    return stamps;
  }

  async beforeShell(id) {
    const files = await this.tracked();
    this.snapshots.set(id, files ? await this.stamp(files) : null);
  }

  async afterShell(id, signal) {
    if (!this.snapshots.has(id)) return null;
    const before = this.snapshots.get(id);
    this.snapshots.delete(id);
    if (!before) return "[LSP check skipped: could not list project files. Shell changes not verified.]";
    try {
      const files = await this.tracked();
      if (!files) return "[LSP check skipped: could not list project files. Shell changes not verified.]";
      const now = await this.stamp(files);
      const changed = [...now].filter(([file, stamp]) => before.get(file) !== stamp).map(([file]) => this.navigator.file(file));
      const deleted = [...before.keys()].filter((file) => !now.has(file) && !existsSync(join(this.cwd, file)));
      if (!changed.length && !deleted.length) return null;
      const shown = deleted.slice(0, 5).join(", ") + (deleted.length > 5 ? `, +${deleted.length - 5} more` : "");
      const removal = deleted.length ? `[Deleted ${shown}; files importing ${deleted.length === 1 ? "it" : "them"} were not checked.]` : "";
      if (!changed.length) return removal;
      const checked = changed.slice(0, maxFiles);
      const rows = await this.queue(() => this.collect(checked, signal));
      // A shell command has no per-file baseline, so these may include older errors.
      const note = this.format(rows, checked.length, "", changed.length - checked.length);
      return removal ? `${note}\n${removal}` : note;
    } catch (error) {
      return `[LSP check failed: ${reason(error)}. Shell changes not verified.]`;
    }
  }

  format(rows, checked, label, skipped) {
    const note = skipped ? ` ${skipped} more files not checked.` : "";
    if (!rows.length) return `[LSP: clean, ${checked} file${checked === 1 ? "" : "s"}.${note}]`;
    const lines = rows.slice(0, maxShown).map(({ file, line, column, code, text }) =>
      `${this.navigator.label(file)}:${line}:${column} TS${code} ${text}`);
    const more = rows.length > maxShown ? [`[+${rows.length - maxShown} more errors]`] : [];
    return [`[LSP: ${rows.length} ${label}error${rows.length === 1 ? "" : "s"}.${note}]`, ...lines, ...more].join("\n");
  }
}
