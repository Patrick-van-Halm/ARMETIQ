import { realpath } from "node:fs/promises";
import { basename } from "node:path";
import { changedSymbols, isAffectedTestFile, locatedContracts, suggestedTestFiles } from "./graph-changes-evidence.js";
import { changedSnapshots, snapshotFiles, snapshotTexts, workingText } from "./graph-changes-git.js";
import { liveSymbolReader } from "./graph-changes-live-symbols.js";
import { buildImportGraph, importCapabilityDiagnostics, readImportGraph, walkImportGraph } from "./graph-imports.js";
import { importPathEligible, importSource, maxImportFiles, maxImportHits, ordinal, scanImportText } from "./graph-import-scan.js";

const snapshots = ["HEAD", "index", "working tree"];
const maxBytes = 32 * 1024 * 1024;
const batchSize = 24;
const maxEnrichmentFiles = 500;
const statusNames = { A: "added", C: "copied", D: "deleted", M: "modified", R: "renamed", T: "type changed", U: "conflicted", "?": "untracked" };
const display = (path) => JSON.stringify(path).slice(1, -1);
const before = (stage) => stage === "staged" ? "HEAD" : "index";
const after = (stage) => stage === "staged" ? "index" : "working tree";
const failure = (...diagnostics) => ({ findings: [], diagnostics, isError: true });

async function historicalGraph(git, snapshot, head, cwd, signal) {
  const { files, truncated } = await snapshotFiles(cwd, git, snapshot, head);
  const input = [...files.keys()].filter(importSource).sort(ordinal);
  const limits = new Set(truncated ? [`file cap (${maxImportFiles}) or unsupported path`] : []);
  const hits = [];
  let bytes = 0;
  let scanned = 0;
  for (let i = 0; i < input.length; i += batchSize) {
    signal.throwIfAborted();
    const batch = input.slice(i, i + batchSize);
    const texts = await snapshotTexts(cwd, git, files, batch).catch(() => new Map());
    for (const path of batch) {
      const text = texts.get(path);
      if (text == null) { limits.add("unreadable, large or binary sources omitted"); continue; }
      bytes += Buffer.byteLength(text);
      if (bytes > maxBytes) { limits.add("source byte cap"); break; }
      scanned++;
      const parsed = scanImportText(path, text, maxImportHits - hits.length);
      hits.push(...parsed.hits);
      if (parsed.linesTruncated) limits.add("line length cap");
      if (parsed.hitsTruncated) limits.add(`hit cap (${maxImportHits})`);
    }
    if (bytes > maxBytes || hits.length === maxImportHits) {
      if (i + batchSize < input.length && hits.length === maxImportHits) limits.add(`hit cap (${maxImportHits})`);
      break;
    }
  }
  const graph = buildImportGraph([...files.keys()], hits, { label: basename(cwd) });
  const failed = input.length > 0 && !scanned;
  if (limits.size) graph.diagnostics.push(`Import scan ${failed ? "unavailable" : "partial"}: ${[...limits].join(", ")}.`);
  return { ...graph, partial: graph.partial || limits.size > 0, failed, objects: files };
}

async function loadGraphs(cwd, git, head, changes, signal, diagnostics) {
  const stages = new Set(changes.map(({ stage }) => stage));
  const needed = snapshots.filter((snapshot) => [...stages].some((stage) => before(stage) === snapshot || after(stage) === snapshot));
  const entries = await Promise.all(needed.map(async (snapshot) => {
    const graph = await (snapshot === "working tree" ? readImportGraph(cwd, signal) : historicalGraph(git, snapshot, head, cwd, signal))
      .catch(() => ({ files: new Set(), diagnostics: ["Import snapshot unavailable."], failed: true }));
    return [snapshot, graph];
  }));
  for (const [snapshot, graph] of entries) diagnostics.push(...graph.diagnostics.map((message) => `${snapshot}: ${message}`));
  diagnostics.push(...importCapabilityDiagnostics(new Set(entries.flatMap(([, graph]) => [...graph.files]))));
  if (entries.some(([, graph]) => graph.unresolved?.length)) diagnostics.push("Unresolved imports were not traversed; run imports to inspect working-tree locations.");
  return new Map(entries);
}

function changeJobs(changes, graphs) {
  const bySeed = new Map();
  for (const change of changes) {
    for (const [side, snapshot] of [["old", before(change.stage)], ["current", after(change.stage)]]) {
      const seed = change[side];
      if (!seed) continue;
      const key = `${seed}\0${snapshot}`;
      if (!bySeed.has(key)) bySeed.set(key, { seed, snapshot, graph: graphs.get(snapshot), direction: "in", owners: [] });
      bySeed.get(key).owners.push({ change, side });
    }
  }
  return [...bySeed.values()].sort((a, b) => ordinal(a.seed, b.seed) || snapshots.indexOf(a.snapshot) - snapshots.indexOf(b.snapshot));
}

function evidenceRows(project) {
  const rows = new Map();
  const add = (distance, source, target, kind, evidence, contexts) => {
    const key = JSON.stringify([distance, source, target, kind, evidence]);
    if (!rows.has(key)) rows.set(key, { distance, source, target, kind, evidence, contexts: new Set() });
    for (const context of contexts) rows.get(key).contexts.add(context);
  };
  const findings = () => [...rows.values()].sort((a, b) => a.distance - b.distance || ordinal(a.source, b.source) ||
    ordinal(a.target, b.target) || ordinal(a.kind, b.kind) || ordinal(a.evidence, b.evidence)).map(({ evidence, contexts }) => ({
    text: `${project}: ${evidence} [${[...contexts].join("; ")}]`, search: `${project} ${evidence} ${[...contexts].join(" ")}`,
  }));
  return { add, findings };
}

function affectedFiles(jobs, graphs, depth, signal, report, diagnostics) {
  const files = new Map();
  const join = (snapshot, path, contexts, kind) => {
    const key = `${snapshot}\0${path}`;
    if (!files.has(key)) files.set(key, { snapshot, path, contexts: new Set(), kinds: new Set() });
    const row = files.get(key);
    for (const context of contexts) row.contexts.add(context);
    row.kinds.add(kind);
  };
  for (const { seed, snapshot, owners } of jobs) {
    join(snapshot, seed, owners.map(({ change }) => `${change.stage} · ${snapshot}`), "changed");
  }
  const eligible = jobs.filter(({ graph }) => !graph.failed);
  if (eligible.length < jobs.length) diagnostics.push(`${jobs.length - eligible.length} snapshot seed(s) unvisited: import snapshot unavailable.`);
  const walked = walkImportGraph(eligible, depth, signal);
  diagnostics.push(`Traversal depth limit: ${depth} hop(s).`, ...walked.diagnostics);
  for (const { job, target, distance, edges } of walked.paths) {
    const { seed, snapshot, owners } = eligible[job];
    const contexts = owners.map(({ change, side }) => {
      const later = graphs.get(after(change.stage));
      const removed = side === "old" && (!change.current || (!later.partial && !later.failed && edges.some((edge) =>
        !later.out.get(edge.source)?.some((other) => other.target === edge.target && other.kind === edge.kind && other.typeOnly === edge.typeOnly))));
      return `${change.stage} · ${snapshot}${removed ? " · historical link" : ""}`;
    });
    const chain = edges.map(({ source, target, line, kind }) => `${display(source)}:${line} → ${display(target)} (${kind})`).join(" | ");
    report.add(distance, seed, target, "impact", `Affected consumer ${display(target)} for ${display(seed)} (${distance} hop${distance === 1 ? "" : "s"}; resolved imports): ${chain}`, contexts);
    join(snapshot, target, contexts, "imports");
  }
  return files;
}

async function readEvidence(cwd, git, graphs, files, signal, diagnostics) {
  const texts = new Map();
  // Interleave distinct seeds across snapshots before using the bounded enrichment budget.
  const rows = [...files.values()].filter(({ path }) => importPathEligible(path));
  const selected = rows.slice(0, maxEnrichmentFiles);
  if (selected.length < rows.length) diagnostics.push(`Evidence partial: ${rows.length - selected.length} file snapshots omitted by the ${maxEnrichmentFiles}-file enrichment cap.`);
  let bytes = 0;
  for (const snapshot of snapshots) {
    const paths = selected.filter((item) => item.snapshot === snapshot).map(({ path }) => path);
    for (let i = 0; i < paths.length; i += batchSize) {
      if (signal.aborted) { diagnostics.push("File enrichment timed out; some symbol and contract evidence is unavailable."); return texts; }
      const batch = paths.slice(i, i + batchSize);
      const entries = snapshot === "working tree" ? await Promise.all(batch.map(async (path) => [path, await workingText(cwd, path, signal).catch(() => null)])) :
        await snapshotTexts(cwd, git, graphs.get(snapshot)?.objects ?? new Map(), batch).catch(() => new Map());
      for (const [path, text] of entries) {
        if (text == null) continue;
        bytes += Buffer.byteLength(text);
        if (bytes > maxBytes) { diagnostics.push("File enrichment reached the source byte cap."); return texts; }
        texts.set(`${snapshot}\0${path}`, text);
      }
    }
  }
  return texts;
}

async function addChanges(changes, texts, report, live, signal) {
  for (const change of changes) {
    signal?.throwIfAborted();
    const { path, old, current, kind, stage } = change;
    const identity = old && current && old !== current ? `${display(old)} → ${display(current)}` : display(path);
    const comparison = `${stage} · ${before(stage)} → ${after(stage)}`;
    const limits = new Set();
    if (kind === "U") limits.add("unmerged index; no unambiguous file snapshot");
    for (const [side, snapshot] of [["old", before(stage)], ["current", after(stage)]]) {
      const file = change[side];
      if (!file) continue;
      const text = texts.get(`${snapshot}\0${file}`);
      if (text == null) { limits.add("binary, excluded, too large or unreadable snapshot content"); continue; }
      const ranges = change.ranges?.[side] ?? (kind === "?" && text ? [[1, text.split("\n").length]] : []);
      const evidence = await changedSymbols(file, text, ranges, snapshot === "working tree" ? live : undefined)
        .catch(() => ({ rows: [], reason: "symbol scan unavailable" }));
      signal?.throwIfAborted();
      if (evidence.reason) limits.add(`${snapshot}: ${evidence.reason}`);
      for (const { name, line, basis } of evidence.rows) report.add(0, file, file, "symbol", `Changed symbol ${name} at ${display(file)}:${line} (${basis})`, [`${stage} · ${snapshot}`]);
    }
    // Keep file identity stable across duplicate staged/unstaged observations; details belong to the stage label.
    report.add(0, old ?? path, current ?? path, "file", `Changed file ${identity} (${statusNames[kind] ?? "changed"})`, [
      `${comparison}${limits.size ? ` · file-only where needed: ${[...limits].join(", ")}` : ""}`,
    ]);
  }
}

function joinEvidence(project, graphs, files, texts, jobs, report) {
  const testsBySnapshot = new Map([...graphs].map(([snapshot, graph]) => [snapshot, [...graph.files].filter(isAffectedTestFile)]));
  const suggested = new Map();
  for (const [key, { path, kinds, contexts }] of files) {
    const text = texts.get(key);
    if (text != null) {
      for (const { line, identity } of locatedContracts(project, path, text)) {
        report.add(1, path, path, "contract", `Located contract ${identity} at ${display(path)}:${line} (text scan)`, contexts);
      }
      if (path.endsWith(".rs") && /#\[(cfg\()?test\)?\]/.test(text)) {
        report.add(1, path, path, "test", `Affected test ${display(path)} (inline Rust test marker)`, contexts);
      }
    }
    if (isAffectedTestFile(path)) report.add(1, path, path, "test", `Affected test ${display(path)} (${kinds.has("changed") ? "changed file" : "resolved imports"})`, contexts);
  }
  for (const { seed, snapshot, owners } of jobs.slice(0, maxEnrichmentFiles)) {
    if (isAffectedTestFile(seed)) continue;
    if (!suggested.has(snapshot)) suggested.set(snapshot, new Set(testsBySnapshot.get(snapshot).filter((path) => files.has(`${snapshot}\0${path}`))));
    for (const file of suggestedTestFiles(seed, testsBySnapshot.get(snapshot), suggested.get(snapshot))) {
      report.add(1, seed, file, "test suggestion", `Possible affected test ${display(file)} for ${display(seed)} (filename suggestion only; unverified)`, owners.map(({ change }) => `${change.stage} · ${snapshot}`));
    }
  }
}

// Do not use the workspace TypeScript navigator here: it can launch checkout-provided tooling.
export async function changedGraph(cwd, input, signal, { external } = {}) {
  const { project, scope = "both", depth = 2 } = input;
  if (!["staged", "unstaged", "both"].includes(scope) || !Number.isInteger(depth) || depth < 1 || depth > 5) return failure("Invalid changes scope or traversal depth.");
  const timer = AbortSignal.timeout(58_000);
  const combined = signal ? AbortSignal.any([signal, timer]) : timer;
  let data;
  try {
    cwd = await realpath(cwd);
    data = await changedSnapshots(cwd, scope, combined, input.filesOnly);
  } catch {
    signal?.throwIfAborted();
    return failure("Git changes unavailable: could not read the checkout within its limits.");
  }
  const { git, head, diagnostics, failed } = data;
  if (failed) return failure(...diagnostics);
  const conflicts = new Set(data.changes.filter(({ kind }) => kind === "U").map(({ stage, path }) => `${stage}\0${path}`));
  const changes = data.changes.filter(({ stage, path, kind }) => kind === "U" ||
    ((kind !== "?" || importPathEligible(path)) && !conflicts.has(`${stage}\0${path}`)));
  if (!changes.length) return { findings: [], diagnostics };
  if (input.filesOnly) {
    const findings = changes.map(({ stage, path, old, kind }) => {
      const rename = old && old !== path ? display(old) + " → " : "";
      return { text: `${stage} (${statusNames[kind] ?? "changed"}): ${rename}${display(path)}` };
    });
    return { findings, diagnostics };
  }
  const graphs = await loadGraphs(cwd, git, head, changes, combined, diagnostics);
  signal?.throwIfAborted();
  if (timer.aborted) diagnostics.push("Snapshot scan timed out; import and enrichment results may be incomplete.");
  const report = evidenceRows(project);
  const jobs = changeJobs(changes, graphs);
  const files = affectedFiles(jobs, graphs, depth, signal, report, diagnostics);
  const texts = await readEvidence(cwd, git, graphs, files, combined, diagnostics);
  signal?.throwIfAborted();
  await addChanges(changes, texts, report, liveSymbolReader(cwd, external, combined), signal);
  signal?.throwIfAborted();
  joinEvidence(project, graphs, files, texts, jobs, report);
  return { findings: report.findings(), diagnostics };
}
