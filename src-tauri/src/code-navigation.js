import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const requestTimeout = 30_000;
const maxBodyLines = 400;
const pageSize = 50;
const containers = new Set(["class", "interface", "enum", "module"]);
const outlineKinds = new Set(["class", "interface", "type", "enum", "function", "method", "getter", "setter", "property", "const", "let", "var", "module"]);

// tsconfig is JSONC: drop comments and trailing commas outside strings.
const jsonString = String.raw`"(?:\\.|[^"\\])*"`;
const parseJsonc = (text) => JSON.parse(text
  .replace(new RegExp(`(${jsonString})|//[^\\n]*|/\\*[\\s\\S]*?\\*/`, "g"), (_, string) => string ?? "")
  .replace(new RegExp(`(${jsonString})|,(\\s*[}\\]])`, "g"), (_, string, close) => string ?? close));

// Breadth-first, skipping dependencies and hidden folders.
function firstSource(root) {
  for (const folders = [root]; folders.length;) {
    const folder = folders.shift();
    if (workspacePathProblem(folder)) continue;
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }
    const file = entries.find((entry) => entry.isFile() && /\.[cm]?tsx?$/.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name));
    if (file) return join(folder, file.name);
    folders.push(...entries.filter((entry) => entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith("."))
      .map((entry) => join(folder, entry.name)));
  }
}

// Uses the project's own TypeScript. A copy committed to the repository is not trusted to run.
export function findTsServer(cwd) {
  const script = join(cwd, "node_modules", "typescript", "lib", "tsserver.js");
  if (!existsSync(join(cwd, "tsconfig.json")) || !existsSync(script)) return null;
  try {
    const tracked = execFileSync("git", ["ls-files", "--", "node_modules/typescript/lib/tsserver.js"], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, windowsHide: true,
    });
    return tracked.trim() ? null : script;
  } catch {
    return null;
  }
}

export class TsServer {
  seq = 0;
  pending = new Map();
  buffer = Buffer.alloc(0);
  opened = new Map();
  closed = false;

  constructor(script, cwd, { executable = "node", args = [] } = {}) {
    this.child = spawn(executable, [script, "--disableAutomaticTypingAcquisition", "--suppressDiagnosticEvents", ...args], {
      cwd, stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
    });
    this.child.on("error", () => this.close());
    this.child.on("close", () => this.close());
    this.child.stdin.on("error", () => this.close());
    this.child.stdout.on("data", (chunk) => this.receive(chunk));
    this.send("configure", { preferences: { providePrefixAndSuffixTextForRename: true } });
  }

  receive(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const header = this.buffer.indexOf("\r\n\r\n");
      if (header < 0) return;
      const length = Number(this.buffer.subarray(0, header).toString().match(/Content-Length: (\d+)/i)?.[1]);
      if (!Number.isFinite(length)) return this.close();
      const start = header + 4;
      if (this.buffer.length < start + length) return;
      const body = this.buffer.subarray(start, start + length).toString();
      this.buffer = this.buffer.subarray(start + length);
      try {
        const message = JSON.parse(body);
        if (message.type !== "response") continue;
        const waiter = this.pending.get(message.request_seq);
        this.pending.delete(message.request_seq);
        if (message.success) waiter?.resolve(message.body);
        else waiter?.reject(new Error(message.message || "TypeScript could not answer."));
      } catch {
        // Ignore a malformed server event; the request timeout reports a lost reply.
      }
    }
  }

  send(command, args) {
    const seq = ++this.seq;
    this.child.stdin.write(`${JSON.stringify({ seq, type: "request", command, arguments: args })}\n`);
    return seq;
  }

  // Files can change through edits or shell commands, so each use syncs with disk.
  open(file) {
    const stat = statSync(file, { throwIfNoEntry: false });
    const known = this.opened.get(file);
    if (!stat) {
      if (known !== undefined) this.send("close", { file });
      this.opened.delete(file);
      return;
    }
    const version = `${stat.mtimeMs}:${stat.size}`;
    if (known === version) return;
    this.opened.set(file, version);
    if (known === undefined) this.send("open", { file });
    else this.send("reload", { file, tmpfile: file });
  }

  request(command, args, signal) {
    if (this.closed) return Promise.reject(new Error("The TypeScript server stopped."));
    return new Promise((done, fail) => {
      const seq = this.send(command, args);
      const finish = (action, value) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        this.pending.delete(seq);
        action(value);
      };
      const aborted = () => finish(fail, new Error("Cancelled."));
      const timer = setTimeout(() => finish(fail, new Error("The TypeScript server timed out.")), requestTimeout);
      signal?.addEventListener("abort", aborted, { once: true });
      this.pending.set(seq, { resolve: (value) => finish(done, value), reject: (error) => finish(fail, error) });
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const { reject } of this.pending.values()) reject(new Error("The TypeScript server stopped."));
    this.pending.clear();
    this.child.kill();
  }
}

function flatten(items, depth = 0, parent = null) {
  return (items ?? []).flatMap((item) => [
    { item, depth, parent },
    ...flatten(item.childItems, depth + 1, item),
  ]);
}

export class SymbolLookupError extends Error {}

// The body and call directions share evidence only within one context action.
const contextEvidence = new AsyncLocalStorage();
export const withCodeContext = (run) => contextEvidence.run(new WeakMap(), run);

export async function reuseCodeEvidence(key, signal, read) {
  const scope = contextEvidence.getStore();
  if (!scope) return read();
  signal?.throwIfAborted();
  const entry = key();
  if (!entry) return read();
  const [owner, ...parts] = entry;
  if (!scope.has(owner)) scope.set(owner, new Map());
  const values = scope.get(owner);
  const id = JSON.stringify(parts);
  if (values.has(id)) return values.get(id);
  const value = await read();
  signal?.throwIfAborted();
  values.set(id, value);
  return value;
}

export function codeFileRevision(file) {
  const info = statSync(file, { bigint: true, throwIfNoEntry: false });
  return info && `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

let workspacePathGuard;
let workspaceSearchGlobs;

// Policy is installed in each stack checkout process before its first tool call.
export function setWorkspacePathGuard(guard, searchGlobs) {
  workspacePathGuard = guard;
  workspaceSearchGlobs = searchGlobs;
}

export const excludedWorkspaceGlobs = (path) => workspaceSearchGlobs?.(path) ?? [];

export const workspacePathProblem = (path) => workspacePathGuard?.(path);

export function checkWorkspacePath(path) {
  const problem = workspacePathProblem(path);
  if (problem) throw new SymbolLookupError(problem);
}

export class CodeNavigator {
  constructor(script, cwd) {
    this.script = script;
    this.cwd = cwd;
  }

  get server() {
    if (!this.current || this.current.closed) this.current = new TsServer(this.script, this.cwd);
    return this.current;
  }

  close() {
    this.current?.close();
  }

  file(path) {
    const file = resolve(this.cwd, path.replace(/^@/, ""));
    checkWorkspacePath(file);
    return file.replaceAll("\\", "/");
  }

  label(file) {
    checkWorkspacePath(file);
    return relative(this.cwd, file).replaceAll("\\", "/");
  }

  async tree(file, signal) {
    checkWorkspacePath(file);
    this.server.open(file);
    const root = await this.server.request("navtree", { file }, signal);
    return root?.childItems ?? [];
  }

  async diagnostics(path, signal) {
    const file = this.file(path);
    this.server.open(file);
    const args = { file, includeLinePosition: false };
    const [syntax, semantic] = await Promise.all([
      this.server.request("syntacticDiagnosticsSync", args, signal),
      this.server.request("semanticDiagnosticsSync", args, signal),
    ]);
    return [...(syntax ?? []), ...(semantic ?? [])]
      .filter((entry) => entry.category === "error")
      .map((entry) => ({
        file,
        line: entry.start.line,
        column: entry.start.offset,
        code: entry.code,
        text: String(entry.text).split("\n")[0].slice(0, 220),
      }));
  }

  async importers(path, signal) {
    const file = this.file(path);
    this.server.open(file);
    const body = await this.server.request("fileReferences", { file }, signal);
    return [...new Set((body?.refs ?? []).map((ref) => ref.file))]
      .filter((entry) => entry !== file && !/\/node_modules\/|\.d\.[cm]?ts$/.test(entry));
  }

  async outlineInfo(path, signal) {
    const file = this.file(path);
    const lines = readFileSync(file, "utf8").split("\n").length;
    const rows = [];
    let largest = 0;
    const walk = (items, depth) => {
      for (const item of items ?? []) {
        if (!outlineKinds.has(item.kind) || item.text.startsWith("<")) continue;
        const span = item.spans?.[0];
        const range = span ? `L${span.start.line}-${span.end.line}` : "";
        if (span && depth === 0) largest = Math.max(largest, span.end.line - span.start.line + 1);
        rows.push(`${"  ".repeat(depth)}${range} ${item.kind} ${item.text}`);
        if (containers.has(item.kind)) walk(item.childItems, depth + 1);
      }
    };
    walk(await this.tree(file, signal), 0);
    return {
      text: rows.length ? `${this.label(file)} (${lines} lines)\n${rows.join("\n")}` : null,
      symbols: rows.length,
      largest,
      lines,
    };
  }

  async outline(path, signal) {
    return (await this.outlineInfo(path, signal)).text;
  }

  // navto needs one open file so TypeScript can choose the project.
  async anchor(path) {
    if (path) return this.file(path);
    const config = parseJsonc(readFileSync(this.file("tsconfig.json"), "utf8"));
    for (const path of Array.isArray(config.files) ? config.files : []) {
      if (typeof path !== "string") continue;
      const file = resolve(this.cwd, path);
      if (!workspacePathProblem(file) && existsSync(file)) return this.file(file);
    }
    // Without include, TypeScript takes every source file under the project root.
    const include = Array.isArray(config.include) && config.include.length ? config.include : ["src", "."];
    for (const entry of include.filter((value) => typeof value === "string")) {
      const root = join(this.cwd, entry.replace(/\/?\*.*$/, ""));
      if (workspacePathProblem(root)) continue;
      // An include entry may name a source file directly, such as vite.config.ts.
      if (/\.[cm]?tsx?$/.test(root) && !/\.d\.[cm]?ts$/.test(root) && existsSync(root) && statSync(root).isFile()) return this.file(root);
      for (const name of ["main.tsx", "main.ts", "index.tsx", "index.ts", "app.tsx", "app.ts"]) {
        const candidate = join(root, name);
        if (!workspacePathProblem(candidate) && existsSync(candidate)) return this.file(candidate);
      }
      // Any included source file lets TypeScript choose the project.
      const source = firstSource(root);
      if (source) return this.file(source);
    }
    throw new Error("Pass path so TypeScript can choose the project.");
  }

  async search(symbol, path, signal) {
    const file = await this.anchor(path);
    this.server.open(file);
    const name = symbol.split(".").at(-1);
    const rows = await this.server.request("navto", { searchValue: name, file, maxResultCount: 200 }, signal);
    return (rows ?? []).filter((row) => !/\/node_modules\/|\.d\.[cm]?ts$/.test(row.file) && !workspacePathProblem(row.file));
  }

  async find(symbol, path, signal) {
    const [name, container] = symbol.split(".").reverse();
    const file = path ? this.file(path) : undefined;
    const rows = file
      ? flatten(await this.tree(file, signal)).flatMap(({ item, parent }) => {
        const start = item.nameSpan?.start ?? item.spans?.[0]?.start;
        return start && item.text.toLowerCase().includes(name.toLowerCase())
          ? [{ file, start, name: item.text, kind: item.kind, containerName: parent?.text }] : [];
      })
      : await this.search(symbol, undefined, signal);
    const scoped = container ? rows.filter((row) => row.containerName === container) : rows;
    if (!scoped.length) return `No TypeScript symbols match ${symbol}${file ? ` in ${this.label(file)}` : ""}.`;
    scoped.sort((a, b) => Number(b.name === name) - Number(a.name === name));
    const shown = scoped.slice(0, 30).map((row) =>
      `${row.kind} ${row.containerName ? `${row.containerName}.` : ""}${row.name} ${this.label(row.file)}:${row.start.line}`);
    return [...shown, ...(scoped.length > 30 ? [`[Showing 30 of ${scoped.length}. Use a more specific name.]`] : [])].join("\n");
  }

  async locate(symbol, path, signal) {
    return reuseCodeEvidence(() => {
      // A project-wide lookup can change even when its previous declaration file does not.
      if (!path) return undefined;
      const file = this.file(path);
      const revision = codeFileRevision(file);
      return revision && [this.server, "locate", file, revision, symbol];
    }, signal, async () => {
      const rows = await this.candidates(symbol, path, signal);
      if (rows.length > 1) throw this.ambiguous(symbol, rows);
      return rows[0];
    });
  }

  ambiguous(symbol, rows) {
    return new SymbolLookupError(`${symbol} is ambiguous. Pass the matching path or Container.name:\n${rows.slice(0, 15).map((row) =>
      `${row.kind} ${row.containerName ? `${row.containerName}.` : ""}${row.name} ${this.label(row.file)}:${row.start.line}`).join("\n")}`);
  }

  async candidates(symbol, path, signal) {
    const parts = symbol.split(".");
    const name = parts.at(-1);
    const container = parts.length > 1 ? parts.at(-2) : null;
    let rows = (await this.search(symbol, path, signal)).filter((row) =>
      row.name === name && (!container || row.containerName === container));
    if (path) rows = rows.filter((row) => row.file === this.file(path));
    if (!rows.length && path) {
      const match = flatten(await this.tree(this.file(path), signal)).find(({ item, parent }) =>
        item.text === name && item.nameSpan && (!container || parent?.text === container));
      if (match) rows = [{ file: this.file(path), start: match.item.nameSpan.start, name, kind: match.item.kind }];
    }
    if (!rows.length) {
      throw new SymbolLookupError(`No exact symbol ${symbol}${path ? ` in ${this.label(this.file(path))}` : ""}. Use code find for spelling or grep for literal text.`);
    }
    return rows;
  }

  async refsAt(row, signal) {
    this.server.open(row.file);
    const body = await this.server.request("references", { file: row.file, line: row.start.line, offset: row.start.offset }, signal);
    return (body?.refs ?? []).filter((ref) => !/\/node_modules\//.test(ref.file) && !workspacePathProblem(ref.file));
  }

  async declaration(symbol, path, signal) {
    const row = await this.locate(symbol, path, signal);
    const parts = symbol.split(".");
    const name = parts.at(-1);
    const container = parts.at(-2);
    const coversStart = ({ start, end }) =>
      (row.start.line > start.line || (row.start.line === start.line && row.start.offset >= start.offset)) &&
      (row.start.line < end.line || (row.start.line === end.line && row.start.offset < end.offset));
    const declaration = flatten(await this.tree(row.file, signal)).find(({ item, parent }) =>
      item.text === name && (!container || parent?.text === container) && item.spans?.some(coversStart));
    return { row, span: declaration?.item.spans.find(coversStart) };
  }

  async body(symbol, path, signal) {
    const { row, span } = await this.declaration(symbol, path, signal);
    if (!span) throw new SymbolLookupError(`No body for ${symbol}. Use read path=${this.label(row.file)} offset=${row.start.line}.`);
    const source = readFileSync(row.file, "utf8").split(/\r?\n/);
    const end = Math.min(span.end.line, span.start.line + maxBodyLines - 1);
    const lines = source.slice(span.start.line - 1, end);
    if (end === span.end.line) lines[lines.length - 1] = lines.at(-1).slice(0, span.end.offset - 1);
    lines[0] = lines[0].slice(span.start.offset - 1);
    const note = end < span.end.line ? `\n[Showing ${maxBodyLines} lines. Use read with offset=${end + 1}.]` : "";
    return `${this.label(row.file)}:${span.start.line}-${end}\n${lines.join("\n")}${note}`;
  }

  async references(symbol, path, skip, signal) {
    const rows = await this.candidates(symbol, path, signal);
    const refs = await this.refsAt(rows[0], signal);
    if (rows.length > 1) {
      // A getter/setter pair is one property when TypeScript reports the same usages for both.
      const accessors = rows.length === 2 && new Set(rows.map((row) => row.kind)).size === 2
        && rows.every((row) => row.kind === "getter" || row.kind === "setter");
      const key = (list) => list.map((ref) => `${ref.file}:${ref.start.line}:${ref.start.offset}`).sort().join("|");
      if (!accessors || key(refs) !== key(await this.refsAt(rows[1], signal))) throw this.ambiguous(symbol, rows);
    }
    const page = refs.slice(skip, skip + pageSize);
    const groups = new Map();
    for (const ref of page) {
      const label = this.label(ref.file);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(`  ${ref.start.line}${ref.isDefinition ? " (definition)" : ""}: ${(ref.lineText ?? "").trim().slice(0, 120)}`);
    }
    const text = [...groups].flatMap(([label, lines]) => [label, ...lines]).join("\n");
    const more = skip + pageSize < refs.length ? `\n[Showing ${skip + 1}-${skip + page.length} of ${refs.length}. Use skip=${skip + pageSize}.]` : "";
    return `${refs.length} references\n${text}${more}`;
  }
}
