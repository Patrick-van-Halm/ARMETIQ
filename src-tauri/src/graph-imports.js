import { basename, join } from "node:path";
import { workspacePathProblem } from "./code-navigation.js";
import { localImportSource } from "./graph-import-local.js";
import { resolveImportHits } from "./graph-import-resolver.js";
import { languageFor } from "./lsp-servers.js";
import {
  ignoredImportPath, importPathEligible, importSource, maxImportFiles, maxImportHits,
  ordinal, workingImportData,
} from "./graph-import-scan.js";

const maxVisited = 500;
const maxExamined = 2_000;

function edgeOrder(a, b) {
  return ordinal(a.source, b.source) || ordinal(a.target ?? "", b.target ?? "") ||
    ordinal(a.kind, b.kind) || a.line - b.line || a.column - b.column || Number(a.typeOnly) - Number(b.typeOnly);
}

function indexEdges(edges, key, neighbor) {
  const index = new Map();
  for (const edge of edges) {
    const path = edge[key];
    if (!index.has(path)) index.set(path, []);
    index.get(path).push(edge);
  }
  for (const list of index.values()) {
    list.sort((a, b) => ordinal(a[neighbor], b[neighbor]) ||
      a.line - b.line || a.column - b.column || edgeOrder(a, b));
  }
  return index;
}

export function buildImportGraph(files, hits, { label } = {}) {
  const sorted = [...new Set(files)].filter(importPathEligible).sort(ordinal);
  const eligible = new Set(sorted.slice(0, maxImportFiles));
  const diagnostics = [];
  if (sorted.length > maxImportFiles) diagnostics.push(`Import scan partial: file cap (${maxImportFiles}).`);
  if (hits.length > maxImportHits) diagnostics.push(`Import scan partial: hit cap (${maxImportHits}).`);
  const observations = resolveImportHits(eligible, hits.slice(0, maxImportHits), { label, fileOnly: true });
  const edges = [];
  const unresolved = [];
  const emitted = new Set();
  for (const edge of observations.sort(edgeOrder)) {
    const { source, target, line, column, kind, typeOnly, reason } = edge;
    const key = JSON.stringify([source, target, line, column, kind, typeOnly, target ? undefined : reason]);
    if (emitted.has(key)) continue;
    emitted.add(key);
    (target ? edges : unresolved).push(edge);
  }
  return {
    files: eligible, edges, unresolved, diagnostics, partial: diagnostics.length > 0,
    in: indexEdges(edges, "target", "source"), out: indexEdges(edges, "source", "target"),
  };
}

export async function readImportGraph(cwd, signal) {
  const { files, hits, diagnostics, failed, partial, unavailable, excludedFiles } = await workingImportData(cwd, signal);
  const graph = buildImportGraph(files, hits, { label: basename(cwd) });
  return { ...graph, diagnostics: [...diagnostics, ...graph.diagnostics], failed, partial: partial || graph.partial, unavailable, excludedFiles };
}

// Drain one edge per job per round at each BFS layer. A large first seed or
// direction cannot consume all work before the others get a turn.
export function walkImportGraph(jobs, depth, signal) {
  const paths = [];
  const diagnostics = [];
  const states = [];
  let visited = 0;
  let examined = 0;
  let capped;
  const unvisited = [];
  for (const [job, request] of jobs.entries()) {
    if (!request.graph.files.has(request.seed) || visited >= maxVisited) {
      unvisited.push(job);
      continue;
    }
    states.push({ job, request, seen: new Set([request.seed]), frontier: [{ target: request.seed, edges: [] }] });
    visited++;
  }
  if (unvisited.length) diagnostics.push(`Traversal did not start ${unvisited.length} seed/direction job(s): unavailable seeds or visited-file cap.`);

  for (let distance = 1; distance <= depth; distance++) {
    signal?.throwIfAborted();
    let active = states.map((state) => ({
      ...state,
      candidates: frontierEdges(state),
      next: [],
    }));
    const layer = active;
    while (active.length) {
      signal?.throwIfAborted();
      const remaining = [];
      for (const state of active) {
        const candidate = state.candidates.next();
        if (candidate.done) continue;
        if (visited === maxVisited) { capped = `${maxVisited} visited files`; break; }
        if (examined === maxExamined) { capped = `${maxExamined} examined edges`; break; }
        examined++;
        remaining.push(state);
        const { target, edges } = candidate.value;
        if (state.seen.has(target)) continue;
        visited++;
        state.seen.add(target);
        state.next.push({ target, edges });
        paths.push({ job: state.job, distance, target, edges });
      }
      if (capped) break;
      active = remaining;
    }
    if (capped) break;
    for (const [i, state] of states.entries()) state.frontier = layer[i].next;
    if (states.every((state) => !state.frontier.length)) break;
  }

  if (!capped) {
    // Inspect the depth boundary without following it; cycles alone are not unexplored work.
    boundary: for (const state of states) {
      for (const { target } of frontierEdges(state)) {
        signal?.throwIfAborted();
        if (examined === maxExamined) { capped = `${maxExamined} examined edges`; break boundary; }
        examined++;
        if (!state.seen.has(target)) {
          diagnostics.push(`Traversal partial: depth ${depth} reached; additional reachable files were not explored.`);
          break boundary;
        }
      }
    }
  }
  if (capped) diagnostics.push(`Traversal partial: ${capped} cap; some reachable files may not have been explored.`);
  return { paths, diagnostics, unvisited };
}

function* frontierEdges({ frontier, request: { graph, direction } }) {
  const key = direction === "in" ? "source" : "target";
  for (const path of frontier) {
    for (const edge of graph[direction].get(path.target) ?? []) {
      yield { target: edge[key], edges: [...path.edges, edge] };
    }
  }
}

const display = (path) => JSON.stringify(path).slice(1, -1);
const location = ({ source, line, column }) => `${display(source)}:${line}:${column}`;
const evidence = (edge) => `${location(edge)} → ${display(edge.target)} (${edge.kind}${edge.typeOnly ? ", type-only" : ""}; resolved file)`;
const unresolvedEvidence = (edge) => `${location(edge)} — unresolved ${edge.kind}: ${edge.reason}`;
const failure = (...diagnostics) => ({ findings: [], diagnostics, isError: true });

export function importCapabilityDiagnostics(files) {
  const unsupported = new Set();
  const observedOnly = new Set();
  let localFallback = false;
  for (const file of files) {
    const language = languageFor(file);
    if (!language) continue;
    if (!importSource(file)) unsupported.add(language);
    else if (["go", "erlang", "systemverilog"].includes(language)) observedOnly.add(language);
    else if (localImportSource(file)) localFallback = true;
  }
  const diagnostics = [];
  if (unsupported.size) diagnostics.push(`Static import fallback unavailable for: ${[...unsupported].sort(ordinal).join(", ")}; absence of edges is not evidence of no imports.`);
  if (observedOnly.size) diagnostics.push(`Static import fallback reports unresolved package/compiler imports only for: ${[...observedOnly].sort(ordinal).join(", ")}; no file targets inferred.`);
  if (localFallback) diagnostics.push("Static import fallback recognizes a subset of literal local forms; build/search paths, aliases, and unrecognized syntax are not inferred.");
  return diagnostics;
}

export async function fileGraph(cwd, input, signal) {
  signal?.throwIfAborted();
  const { path, project, section, depth = 2 } = input;
  const direction = input.direction ?? (section === "impact" ? "in" : "both");
  if (path !== undefined && (!importPathEligible(path) || workspacePathProblem(join(cwd, path))))
    return failure("File excluded from import scans.");
  const graph = await readImportGraph(cwd, signal);
  if (graph.failed) return failure(...graph.diagnostics);
  const diagnostics = [...graph.diagnostics];
  if (path !== undefined && !graph.files.has(path)) {
    if (graph.excludedFiles?.has(path) || await ignoredImportPath(cwd, path, signal))
      return failure(...diagnostics, "File excluded from import scans.");
    if (graph.unavailable?.has(path)) return failure(...diagnostics, "File unavailable for import scanning.");
    return failure(...diagnostics, graph.partial ? "File not found in the partial scan; existence unconfirmed." : "File not found in the checkout.");
  }
  diagnostics.push(...importCapabilityDiagnostics(path !== undefined && direction === "out" ? [path] : graph.files));
  if (path !== undefined && !importSource(path) && !graph.in.has(path))
    return failure(...diagnostics, "Unsupported file type for import scanning.");
  const finding = (body) => ({ text: `${project}: ${body}`, search: `${project} ${body}` });
  if (section === "imports") {
    const rows = [...graph.edges, ...graph.unresolved].filter((edge) => path === undefined ||
      (direction !== "out" && edge.target === path) || (direction !== "in" && edge.source === path));
    if (input.byTarget) {
      rows.sort((a, b) => a.target && b.target ? ordinal(a.target, b.target) || edgeOrder(a, b) :
        a.target ? -1 : b.target ? 1 : edgeOrder(a, b));
      return { findings: rows.map(edge => finding(edge.target ?
        `Resolved ${display(edge.target)} from ${location(edge)} (${edge.kind}${edge.typeOnly ? ", type-only" : ""})` : unresolvedEvidence(edge))), diagnostics };
    }
    return { findings: rows.sort(edgeOrder).map((edge) => finding(edge.target ? evidence(edge) : unresolvedEvidence(edge))), diagnostics };
  }

  const directions = direction === "both" ? ["in", "out"] : [direction];
  const jobs = directions.map((direction) => ({ graph, seed: path, direction }));
  const walked = walkImportGraph(jobs, depth, signal);
  diagnostics.push(`Traversal depth limit: ${depth} hop(s).`, ...walked.diagnostics);
  if (graph.unresolved.length) diagnostics.push("Unresolved imports were not traversed; run imports to inspect their locations.");
  const findings = walked.paths.sort((a, b) => a.distance - b.distance ||
    ordinal(a.edges[0].source, b.edges[0].source) || ordinal(a.target, b.target) || a.job - b.job)
    .map(({ job, target, distance, edges }) => ({
      text: `${project}: ${directions[job]} ${display(target)} (${distance} hop${distance === 1 ? "" : "s"}): ${edges.map(evidence).join(" | ")}`,
      search: display(target),
    }));
  return { findings, diagnostics };
}
