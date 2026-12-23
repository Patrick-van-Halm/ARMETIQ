import { execFile } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { SymbolLookupError, workspacePathProblem } from "./code-navigation.js";
import { languageCalls } from "./graph-lsp.js";
import { tauriCommands } from "./graph-trace-tauri.js";
import { graphGitBinary, graphGitEnv, scopePathspec } from "./graph-git-env.js";

const run = promisify(execFile);
const source = /\.[cm]?[jt]sx?$/i;
const tauriApi = /\/node_modules\/@tauri-apps\/api\/(?:core|tauri)\.(?:d\.)?[cm]?[jt]s$/;
const excluded = /(?:^|\/)(?:\.git|node_modules|dist|target)(?:\/|$)|(?:\.min\.js|\.map|\.lock|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml))$/;
const slash = (path) => path.replaceAll("\\", "/");
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const placeOrder = (a, b) => order(a.path, b.path) || a.line - b.line || a.column - b.column;
const key = (node) => JSON.stringify([node.path, node.line, node.column]);
const location = ({ path, line, column }) => `${path}:${line}:${column}`;
const label = (node) => `${node.name} (${location(node)})`;
const fileLimit = 500;
const edgeLimit = 2000;
const scanLimit = 20_000;
const maxSource = 512 * 1024;
const eligiblePath = (path) => !excluded.test(path) && !/[\\:\0]|(?:^|\/)(?:\.{1,2})?(?:\/|$)/.test(path);

class TraceError extends Error {}

function validateEndpoint(endpoint, side) {
  const { path, symbol } = endpoint ?? {};
  if (!endpoint || Object.keys(endpoint).some((field) => field !== "path" && field !== "symbol") ||
      typeof path !== "string" || !path.trim() || path.length > 1024 || /^[\\/]/.test(path) || /[:\0]/.test(path) ||
      slash(path).split("/").includes("..")) {
    throw new TraceError(`${side}.path must be a project-relative source file path (maximum 1024 characters).`);
  }
  if (typeof symbol !== "string" || !symbol.trim() || symbol.length > 256 || symbol.includes("\0")) {
    throw new TraceError(`${side}.symbol must be a nonblank symbol (maximum 256 characters).`);
  }
  const normalized = slash(path).split("/").filter((segment) => segment && segment !== ".").join("/");
  if (!normalized) throw new TraceError(`${side}.path must identify a source file.`);
  return { path: normalized, symbol: symbol.trim() };
}

async function projectScope(cwd, notes, signal) {
  const root = realpathSync(cwd);
  if (workspacePathProblem(root)) throw new TraceError("Trace project is excluded from workspace access.");
  const binary = graphGitBinary(root);
  const git = (...args) => run(binary, ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
    cwd: root, env: graphGitEnv(), encoding: "utf8", signal, timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
  });
  let listing;
  try {
    const { stdout } = await git("rev-parse", "--show-prefix", "--is-inside-work-tree");
    if (stdout.replaceAll("\r\n", "\n") !== "\ntrue\n") throw new Error("Not a Git checkout root");
    ({ stdout: listing } = await git("ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ".", ...scopePathspec(root)));
  } catch {
    signal.throwIfAborted();
    throw new TraceError("Trace could not enumerate the authorized project's Git files.");
  }
  const listed = [...new Set(listing.split("\0").filter(eligiblePath))];
  if (listed.length > scanLimit) notes.add(`Workspace file scan capped at ${scanLimit} files.`);
  const files = new Set(listed.slice(0, scanLimit));
  function pathProblem(path) {
    if (!eligiblePath(path) || workspacePathProblem(resolve(root, path))) return "excluded from workspace access";
    try {
      const file = resolve(root, path);
      const stat = lstatSync(file);
      if (stat.isSymbolicLink() || realpathSync(file) !== file) return "a symlink or path alias, outside supported trace scope";
      if (!stat.isFile()) return "not a source file";
      if (!files.has(path)) return listed.length > scanLimit ? "not in the bounded workspace scan" : "ignored or excluded from the workspace scan";
      if (stat.size > maxSource) return "too large for trace analysis";
    } catch {
      return "missing or unreadable";
    }
  }
  return {
    root, files, pathProblem,
    fromAbsolute(file) {
      if (!isAbsolute(file)) return undefined;
      const path = slash(relative(root, file));
      return path && path !== ".." && !path.startsWith("../") && !isAbsolute(path) ? path : undefined;
    },
    read(path) {
      signal.throwIfAborted();
      if (pathProblem(path)) return undefined;
      try {
        const file = resolve(root, path);
        const before = lstatSync(file);
        const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          const info = fstatSync(fd);
          if (!info.isFile() || info.ino !== before.ino || info.dev !== before.dev || realpathSync(file) !== file || info.size > maxSource) return undefined;
          const buffer = Buffer.alloc(info.size + 1);
          let size = 0;
          while (size < buffer.length) {
            const bytes = readSync(fd, buffer, size, buffer.length - size, size);
            if (!bytes) break;
            size += bytes;
          }
          if (size > info.size || buffer.subarray(0, size).includes(0)) return undefined;
          return buffer.toString("utf8", 0, size);
        } finally {
          closeSync(fd);
        }
      } catch {
        return undefined;
      }
    },
  };
}

// The server supplies the exact callee span. Only a plain Rust identifier literal
// in its first argument is supported; expressions and unsupported syntax stay unresolved.
function literalCommand(lines, end) {
  let rest = (lines[end.line - 1] ?? "").slice(end.offset - 1, end.offset - 1 + 4096);
  for (let index = end.line; index < lines.length && rest.length < 4096; index++) {
    rest += `\n${lines[index].slice(0, 4095 - rest.length)}`;
  }
  const trivia = (text) => text.replace(/^(?:\s+|\/\*[^]*?\*\/|\/\/[^\n]*(?:\n|$))+/, "");
  rest = trivia(rest);
  if (rest.startsWith("?.")) rest = trivia(rest.slice(2));
  if (rest.startsWith("<")) {
    let depth = 1;
    let end = 1;
    // Recognize simple generic type arguments (including nested names and arrays).
    // Complex type syntax is deliberately not treated as proof of a bridge.
    for (; depth && end < rest.length; end++) {
      const token = rest[end];
      if (token === "<") depth++;
      else if (token === ">") depth--;
      else if (!/[\w\s[\].,|&]/.test(token)) return undefined;
    }
    if (depth) return undefined;
    rest = trivia(rest.slice(end));
  }
  if (!rest.startsWith("(")) return undefined;
  const argument = trivia(rest.slice(1));
  const literal = /^(["'`])([\p{ID_Start}_][\p{ID_Continue}]*)\1/u.exec(argument);
  if (literal && /^[,)]/.test(trivia(argument.slice(literal[0].length)))) return literal[2];
}

function typescriptCalls(nav, scope, tauri, notes, signal) {
  const at = (item) => item?.selectionSpan?.start;
  function nodeFor(item) {
    const path = typeof item?.file === "string" && scope.fromAbsolute(item.file);
    const start = at(item);
    if (!path || !start) return undefined;
    return { path, name: item.containerName ? `${item.containerName}.${item.name}` : item.name, line: start.line, column: start.offset, item };
  }
  return {
    async resolve({ path, symbol }) {
      const lines = scope.read(path)?.split(/\r\n|\r|\n/);
      if (!lines) throw new TraceError(`Could not read ${path} for TypeScript symbol resolution.`);
      const rows = await nav.candidates(symbol, resolve(scope.root, path), signal);
      const nodes = new Map();
      for (const row of rows) {
        // navto can start on a modifier; call hierarchy needs the declaration's name.
        const name = row.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pattern = new RegExp(`(?<![\\w$])${name}(?![\\w$])`, "g");
        let position = row.start;
        const last = Math.min(lines.length, row.end?.line ?? row.start.line);
        for (let line = row.start.line; line <= last; line++) {
          pattern.lastIndex = line === row.start.line ? row.start.offset - 1 : 0;
          const match = pattern.exec(lines[line - 1]);
          if (match) {
            position = { line, offset: match.index + 1 };
            break;
          }
        }
        const prepared = await nav.server.request("prepareCallHierarchy", { file: row.file, ...position }, signal);
        for (const item of Array.isArray(prepared) ? prepared : [prepared]) {
          const node = nodeFor(item);
          if (node?.path === path && item.name === row.name) nodes.set(key(node), node);
        }
      }
      if (rows.length > 1) {
        const candidates = rows.map(({ start }) => location({ path, line: start.line, column: start.offset })).sort(order);
        throw new TraceError(`Ambiguous symbol ${symbol}. Candidates: ${[...new Set(candidates)].slice(0, 15).join(", ")}.`);
      }
      return [...nodes.values()];
    },
    async outgoing(node, examine) {
      const { item } = node;
      const origin = at(item);
      nav.server.open(item.file);
      const calls = await nav.server.request("provideCallHierarchyOutgoingCalls", { file: item.file, ...origin }, signal);
      const edges = [];
      let lines;
      for (const call of calls ?? []) {
        const target = nodeFor(call.to);
        const bridge = call.to?.name === "invoke" && typeof call.to.file === "string" && tauriApi.test(slash(call.to.file));
        if (!call.fromSpans?.length) notes.add("Call hierarchy omitted source locations for some callees; those edges were not followed.");
        for (const { start, end } of call.fromSpans ?? []) {
          if (!examine()) return edges;
          const site = { path: node.path, line: start.line, column: start.offset };
          if (bridge) {
            lines ??= scope.read(node.path)?.split(/\r\n|\r|\n/) ?? [];
            const command = end ? literalCommand(lines, end) : undefined;
            if (!command) {
              notes.add("Unresolved dispatch: a Tauri invocation uses a dynamic or unlocated command name.");
            } else {
              const binding = tauri.resolve(command);
              if (binding) edges.push({ ...binding, site });
              else notes.add("Unresolved dispatch: a literal Tauri invocation has no unique verified registration.");
            }
          } else if (target && source.test(target.path) && !/\.d\.[cm]?ts$/.test(target.path) && !scope.pathProblem(target.path)) {
            edges.push({ target, site });
          } else notes.add("External, excluded or unsupported callees were not followed.");
        }
      }
      return edges;
    },
  };
}

async function endpointNode(endpoint, side, { scope, ts, tauri, lsp }, bridge = false) {
  const { path, symbol } = endpoint;
  const problem = scope.pathProblem(path);
  if (problem) throw new TraceError(`${side}.path ${path}: ${problem}.`);
  let candidates;
  if (bridge && path.endsWith(".rs")) candidates = tauri.declarations(path, symbol);
  if (candidates?.length) return candidates.length === 1 ? candidates[0] : ambiguous(symbol, candidates);
  const backend = lsp.backend(path);
  if (backend === "typescript" && !/\.d\.[cm]?ts$/.test(path)) {
    if (!ts) throw new TraceError(`No TypeScript semantic backend available for ${side}.path ${path}. Run trace in the project checkout session.`);
    candidates = await ts.resolve(endpoint);
  } else if (backend && backend !== "typescript") {
    candidates = await lsp.resolve(endpoint);
  } else {
    throw new TraceError(`No supported semantic backend for ${side}.path ${path}.`);
  }
  if (!candidates.length) throw new TraceError(`No callable symbol ${symbol} in ${path}.`);
  return candidates.length === 1 ? candidates[0] : ambiguous(symbol, candidates);
}

function ambiguous(symbol, candidates) {
  throw new TraceError(`Ambiguous symbol ${symbol}. Candidates: ${candidates.slice(0, 15).map(label).join(", ")}.`);
}

async function walk(from, to, depth, { ts, lsp }, notes, signal) {
  const start = { node: from, distance: 0 };
  const queue = [start];
  const seen = new Set([key(from)]);
  const files = new Set([from.path]);
  let examined = 0;
  let depthLimited = false;
  let edgeLimited = false;
  let fileLimited = false;
  let expanded = 0;
  let failed = false;
  for (let next = 0; next < queue.length; next++) {
    signal.throwIfAborted();
    const current = queue[next];
    if (key(current.node) === key(to)) {
      if (edgeLimited || fileLimited) notes.add("Trace found a path within the traversal budget; unexplored calls may affect shortest-path ordering.");
      return current;
    }
    if (current.distance === depth) {
      depthLimited = true;
      continue;
    }
    if (edgeLimited || fileLimited) continue;
    let points;
    try {
      let node = current.node;
      if (!node.item) {
        const matches = await lsp.resolve({ path: node.path, symbol: node.name });
        if (matches.length !== 1 || key(matches[0]) !== key(node)) {
          notes.add("Could not verify the Rust handler location with the language server.");
          continue;
        }
        node = matches[0];
      }
      points = await (node.project ? lsp : ts).outgoing(node, () => {
        if (examined === edgeLimit) {
          edgeLimited = true;
          return false;
        }
        examined++;
        return true;
      });
      expanded++;
    } catch (error) {
      signal.throwIfAborted();
      failed = true;
      notes.add(error instanceof SymbolLookupError ? error.message : "Semantic call hierarchy was unavailable for one or more visited symbols.");
      continue;
    }
    points.sort((a, b) => placeOrder(a.target, b.target) || placeOrder(a.site, b.site));
    for (const edge of points) {
      const { target } = edge;
      if (seen.has(key(target))) continue;
      if (!files.has(target.path) && files.size === fileLimit) {
        fileLimited = true;
        break;
      }
      seen.add(key(target));
      files.add(target.path);
      queue.push({ node: target, distance: current.distance + 1, parent: current, edge });
    }
  }
  if (failed && !expanded) throw new TraceError("Trace could not expand the starting symbol.");
  if (depthLimited) notes.add(`Traversal stopped at depth ${depth}; deeper calls were not explored.`);
  if (edgeLimited) notes.add(`Traversal stopped after examining ${edgeLimit} call sites.`);
  if (fileLimited) notes.add(`Traversal stopped at the ${fileLimit}-file traversal limit.`);
}

function formatPath(result, from, project, callsOnly) {
  const symbol = callsOnly ? node => node.name : label;
  const site = callsOnly ? ({ path, line }) => `${path}:${line}` : location;
  const lines = [`${project}: From ${symbol(from)} (${result.distance} ${result.distance === 1 ? "hop" : "hops"})`];
  const hops = [];
  for (let current = result; current.edge; current = current.parent) {
    const { edge } = current;
    const proof = edge.registration
      ? `Tauri invoke ${site(edge.site)} → registration ${site(edge.registration)}` : `call ${site(edge.site)}`;
    hops.push(`${proof} → ${symbol(edge.target)}`);
  }
  return [...lines, ...hops.reverse()].join("\n");
}

export async function traceGraph(cwd, input, signal, navigator) {
  const notes = new Set();
  let lsp;
  const timeout = AbortSignal.timeout(30_000);
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    active.throwIfAborted();
    const from = validateEndpoint(input.from, "from");
    const to = validateEndpoint(input.to, "to");
    const depth = input.depth === undefined ? 6 : input.depth;
    if (!Number.isInteger(depth) || depth < 1 || depth > 12) throw new TraceError("Trace depth must be an integer from 1 to 12.");
    const scope = await projectScope(cwd, notes, active);
    const tauri = tauriCommands(scope);
    lsp = languageCalls(scope, navigator, input.server, notes, active);
    const nav = navigator?.typescript ?? (navigator?.cwd ? navigator : undefined);
    const ts = nav && realpathSync(nav.cwd) === scope.root ? typescriptCalls(nav, scope, tauri, notes, active) : undefined;
    const backends = { scope, ts, tauri, lsp };
    const origin = await endpointNode(from, "from", backends);
    const goal = await endpointNode(to, "to", backends, !origin.project);
    const result = await walk(origin, goal, depth, backends, notes, active);
    active.throwIfAborted();
    if (!result) {
      notes.add(notes.size ? "No supported path confirmed within available evidence." : "No supported directed call path found.");
      return { findings: [], diagnostics: [...notes] };
    }
    const text = formatPath(result, origin, input.project ?? "Project", input.callsOnly);
    const search = input.callsOnly ? formatPath(result, origin, input.project ?? "Project") : text;
    return { findings: [{ text, search }], diagnostics: [...notes] };
  } catch (error) {
    const message = signal?.aborted ? "Trace cancelled." : timeout.aborted ? "Trace stopped at the semantic analysis time limit."
      : error instanceof TraceError || error instanceof SymbolLookupError ? error.message : "Trace semantic analysis is unavailable. Check code action=servers for each path and retry after indexing.";
    return { findings: [], diagnostics: [...notes, message], isError: true };
  } finally {
    lsp?.close();
  }
}
