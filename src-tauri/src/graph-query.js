import { lstat } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { checkWorkspacePath } from "./code-navigation.js";
import { redactTranscriptText } from "./transcript-redaction.js";

const fields = {
  connections: [], dependencies: [], contracts: [],
  imports: ["path", "direction", "byTarget"], impact: ["path", "direction", "depth"],
  changes: ["scope", "depth", "filesOnly"], trace: ["from", "to", "depth", "server", "callsOnly"],
};
export const graphSections = Object.keys(fields);

function checkKeys(input, allowed) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a Code Graph request object.");
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw new Error(`Unexpected Code Graph field: ${key}.`);
}

function stringValue(value, field, limit) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || value.length > limit) {
    throw new Error(`Expected a nonempty ${field} (maximum ${limit} characters).`);
  }
  return value;
}

function relativeFile(value) {
  const path = stringValue(value, "path", 1024).replaceAll("\\", "/");
  if (path.includes(":") || path.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) {
    throw new Error("Use a project-relative file path without traversal.");
  }
  return path;
}

export function graphRequest(input, native) {
  const section = input?.section === undefined ? (native ? "connections" : "contracts") : input.section;
  if (!graphSections.includes(section) || (!native && section !== "contracts")) throw new Error("Unsupported Code Graph section on this host.");
  checkKeys(input, ["section", "project", "query", "offset", ...fields[section]]);
  const request = { ...input, section };
  if (input.project !== undefined) request.project = stringValue(input.project, "project", 256).trim();
  if (input.query !== undefined && (typeof input.query !== "string" || input.query.length > 256)) throw new Error("Invalid graph query.");
  if (input.offset !== undefined && (!Number.isInteger(input.offset) || input.offset < 0 || input.offset > 100_000)) throw new Error("Invalid graph offset.");
  if (input.path !== undefined || section === "impact") request.path = relativeFile(input.path);
  if (input.direction !== undefined && (!request.path || !["in", "out", "both"].includes(input.direction))) throw new Error("Direction requires a path and in, out or both.");
  if (input.scope !== undefined && !["both", "staged", "unstaged"].includes(input.scope)) throw new Error("Unknown changes scope.");
  if (input.byTarget !== undefined && typeof input.byTarget !== "boolean") throw new Error("Expected boolean byTarget.");
  if (input.filesOnly !== undefined && typeof input.filesOnly !== "boolean") throw new Error("Expected boolean filesOnly.");
  if (input.filesOnly && input.depth !== undefined) throw new Error("Omit depth for a files-only change list.");
  const maxDepth = section === "trace" ? 12 : 5;
  if (input.depth !== undefined && (!Number.isInteger(input.depth) || input.depth < 1 || input.depth > maxDepth)) throw new Error(`Expected depth 1–${maxDepth}.`);
  if (section === "trace") {
    if (input.callsOnly !== undefined && typeof input.callsOnly !== "boolean") throw new Error("Expected boolean callsOnly.");
    if (input.server !== undefined) request.server = stringValue(input.server, "server", 128);
    for (const key of ["from", "to"]) {
      const endpoint = input[key];
      if (!endpoint) throw new Error(`Trace requires ${key} with path and symbol.`);
      checkKeys(endpoint, ["path", "symbol"]);
      request[key] = { path: relativeFile(endpoint.path), symbol: stringValue(endpoint.symbol, "symbol", 256) };
    }
  }
  return request;
}

export function selectGraphProjects(project, ids) {
  if (project === undefined) return { ids };
  if (ids.includes(project)) return { ids: [project] };
  const matches = ids.filter((id) => id.slice(id.indexOf(":") + 1) === project);
  if (matches.length === 1) return { ids: matches };
  if (matches.length > 1) return { error: `Ambiguous project. Use a numbered project ID: ${matches.toSorted().join(", ")}.` };
  return { error: `No repository matches that project. Available project IDs: ${ids.toSorted().join(", ") || "none"}.` };
}

function selectProjects(input, cwd, repos) {
  const projects = repos ? Array.from(repos() ?? [], ([id, { member }]) => ({ id, member, local: member.target.kind === "local" }))
    : [{ id: `1:${basename(cwd) || cwd}`, cwd, local: true }];
  if (!projects.length) throw new Error("Stack repositories are unavailable.");
  const ids = projects.map(item => item.id);
  if (!input.project && projects.length > 1 && (input.path || input.from)) {
    throw new Error(`Specify a project for this path: ${ids.join(", ")}`);
  }
  const selection = selectGraphProjects(input.project, ids);
  if (selection.error) throw new Error(selection.error);
  return input.project ? projects.filter(item => item.id === selection.ids[0]) : projects;
}

async function checkFile(cwd, path) {
  let current = cwd;
  for (const part of path.split("/")) {
    current = join(current, part);
    checkWorkspacePath(current);
    const info = await lstat(current).catch(error => {
      if (error.code === "ENOENT") throw new Error(`File not found: ${path}`);
      throw error;
    });
    if (info.isSymbolicLink()) throw new Error(`Cannot follow a symbolic link in graph path: ${path}`);
    if (current === join(cwd, path) && !info.isFile()) throw new Error(`Expected a file path: ${path}`);
  }
}

export async function scanProjects(input, signal, { cwd, repos, checkout, navigator }, scan) {
  const projects = selectProjects(input, cwd, repos);
  const findings = [];
  const diagnostics = [];
  let failures = 0;
  for (const project of projects) {
    signal?.throwIfAborted();
    try {
      if (!project.local) throw new Error("Remote stack member: run this section in its checkout session.");
      // A manifest is a selection, not authorization to read an arbitrary local directory.
      const root = repos ? await checkout(project.member, signal) : { text: project.cwd };
      if (root.isError || !isAbsolute(root.text)) throw new Error(root.isError ? root.text : "Invalid checkout root.");
      for (const path of [input.path, input.from?.path, input.to?.path]) if (path) await checkFile(root.text, path);
      const result = await scan(root.text, { ...input, project: project.id }, signal, repos ? undefined : navigator);
      if (result.isError) failures++;
      for (const note of result.diagnostics ?? []) diagnostics.push(`${project.id}: ${note}`);
      if (result.isError && result.text) diagnostics.push(`${project.id}: ${result.text}`);
      for (const row of result.findings ?? []) {
        findings.push(row.text.startsWith(`${project.id}:`) ? row : { ...row, text: `${project.id}: ${row.text}` });
      }
    } catch (error) {
      failures++;
      diagnostics.push(`${project.id}: ${error.message}`);
    }
  }
  return { findings, diagnostics, isError: failures === projects.length, scope: projects.map(item => item.id).join(", ") };
}

function clip(text, bytes) {
  if (Buffer.byteLength(text) <= bytes) return text;
  const suffix = " [clipped; narrow the project or query]";
  const data = Buffer.from(text);
  let end = bytes - suffix.length;
  while ((data[end] & 0xc0) === 0x80) end--;
  return data.toString("utf8", 0, end) + suffix;
}

export function graphPage(report, { section, project, query, offset = 0 }) {
  const match = query?.trim().toLowerCase();
  const scope = report.scope ?? project ?? "authorized projects";
  const notes = [...new Set(report.diagnostics ?? [])];
  const heading = `${section} — ${scope}${report.isError ? " (failed)" : ""}`;
  const lines = [clip(redactTranscriptText(heading), 500)];
  if (notes.length) lines.push(clip(redactTranscriptText(notes.join("\n")), 1000));
  const rows = report.findings ?? [{ text: report.text }];
  let bytes = Buffer.byteLength(lines.join("\n"));
  let index = 0;
  for (const row of rows) {
    if (!row.text) continue;
    const text = redactTranscriptText(row.text);
    if (match && !report.isError) {
      const searchable = row.search === undefined ? text : redactTranscriptText(row.search);
      if (!searchable.toLowerCase().includes(match)) continue;
    }
    if (index++ < offset) continue;
    const line = clip(text, 3300);
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > 4900) {
      lines.push(index - 1 > 100_000 ? "Offset limit reached. Narrow the query." : `Next offset: ${index - 1}`);
      break;
    }
    lines.push(line);
  }
  if (index <= offset && !report.isError) lines.push(offset ? "No observations at this offset." : "No matching observations within the scanned scope.");
  return lines.join("\n");
}
