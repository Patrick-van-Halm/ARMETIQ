import { editsFromWorkspaceEdit } from "./code-edits.js";
import { reuseCodeEvidence, SymbolLookupError } from "./code-navigation.js";
import { locationsOf } from "./lsp-locations.js";
import { inside } from "./lsp-roots.js";

const maxDiagnosticRequests = 20;
const kinds = ["", "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum", "interface", "function", "variable", "const", "string", "number", "boolean", "array", "object", "key", "null", "enum member", "struct", "event", "operator", "type parameter"];

const localPath = (project) => (uri) => typeof uri === "string" && uri.startsWith("file:") ? project.filePath(uri) : null;

// Rows use 1-based lines and columns, like the other code results.
function callRows(project, workspace, calls, direction) {
  const rows = [];
  let external = 0;
  for (const call of calls ?? []) {
    const item = direction === "callers" ? call.from : call.to;
    const file = localPath(project)(item?.uri);
    // A caller is shown at its call site; a callee at its declaration.
    const at = direction === "callers" ? call.fromRanges?.[0]?.start ?? item.selectionRange?.start : item?.selectionRange?.start;
    if (!file || !at || !inside(workspace, file)) {
      external++;
      continue;
    }
    rows.push({ name: item.name, kind: kinds[item.kind] || "symbol", file, line: at.line + 1, column: at.character + 1, calls: call.fromRanges?.length ?? 1 });
  }
  return { rows, external };
}

export async function prepareHierarchy(project, document, navigate, position, signal) {
  if (!document.capabilities.callHierarchyProvider) {
    throw new SymbolLookupError(`The ${project.server.label} server does not provide call hierarchy. Use code action=references.`);
  }
  return reuseCodeEvidence(
    () => [project, "callHierarchy", document.uri, document.version, position.line, position.character], signal, async () => {
      const items = await navigate("textDocument/prepareCallHierarchy", { position });
      const prepared = Array.isArray(items) ? items : items ? [items] : [];
      if (!prepared.length) throw new SymbolLookupError("The language server found no callable symbol there. Use code action=references.");
      return prepared;
    });
}

async function calls(project, document, navigate, { position, direction, workspace, signal }) {
  const [item] = await prepareHierarchy(project, document, navigate, position, signal);
  const method = direction === "callers" ? "callHierarchy/incomingCalls" : "callHierarchy/outgoingCalls";
  return callRows(project, workspace, await project.client.request(method, { item }, signal), direction);
}

async function implementations(project, document, navigate, position, workspace) {
  if (!document.capabilities.implementationProvider) {
    throw new SymbolLookupError(`The ${project.server.label} server does not provide implementations. Use code action=references.`);
  }
  const found = await navigate("textDocument/implementation", { position });
  const rows = locationsOf(Array.isArray(found) ? found : found ? [found] : [], project, workspace)
    .map(({ file, position: at }) => ({ file, line: at.line + 1, column: at.character + 1 }));
  return { rows, external: 0 };
}

async function rename(project, document, navigate, position, newName) {
  const provider = document.capabilities.renameProvider;
  if (!provider) throw new SymbolLookupError(`The ${project.server.label} server does not support rename.`);
  if (provider.prepareProvider && !(await navigate("textDocument/prepareRename", { position }))) {
    throw new SymbolLookupError("The language server says this symbol cannot be renamed here.");
  }
  const edit = await navigate("textDocument/rename", { position, newName });
  if (!edit) throw new SymbolLookupError("The language server returned no rename edits.");
  return { edits: editsFromWorkspaceEdit(edit, localPath(project)) };
}

export function lspSymbolAction(action, { project, document, navigate, position, workspace, newName, signal }) {
  if (action === "callers" || action === "callees") return calls(project, document, navigate, { position, direction: action, workspace, signal });
  if (action === "implementations") return implementations(project, document, navigate, position, workspace);
  if (action === "rename") return rename(project, document, navigate, position, newName);
  throw new SymbolLookupError(`Unsupported action ${action}.`);
}

// Quick fixes for the file's current diagnostics plus organize-imports and fix-all source actions.
export async function lspCodeActions(project, document, file, signal) {
  const provider = document.capabilities.codeActionProvider;
  if (!provider) throw new SymbolLookupError(`The ${project.server.label} server does not provide code actions.`);
  let diagnostics = [];
  if (!project.server.diagnosticsUnavailable) {
    diagnostics = (await project.diagnosticItems(document, file, signal).catch(() => [])) ?? [];
  }
  const last = Math.max(0, document.lines.length - 1);
  const whole = { start: { line: 0, character: 0 }, end: { line: last, character: document.lines[last]?.length ?? 0 } };
  const requests = [
    ...diagnostics.slice(0, maxDiagnosticRequests).map((diagnostic) => ({ range: diagnostic.range, context: { diagnostics: [diagnostic] } })),
    { range: whole, context: { diagnostics: [], only: ["source.organizeImports", "source.fixAll"] } },
  ];
  const found = [];
  const seen = new Set();
  for (const params of requests) {
    signal?.throwIfAborted();
    const actions = await project.client.request("textDocument/codeAction", { textDocument: { uri: document.uri }, ...params }, signal).catch(() => []);
    for (const action of actions ?? []) {
      if (!action?.title) continue;
      const key = JSON.stringify(action);
      if (seen.has(key)) continue;
      seen.add(key);
      const commandOnly = typeof action.command === "string";
      found.push({
        title: action.title,
        kind: commandOnly ? "command" : action.kind ?? "action",
        async edits() {
          if (commandOnly) return null;
          let resolved = action;
          if (!resolved.edit && provider.resolveProvider) resolved = await project.client.request("codeAction/resolve", action, signal);
          return resolved?.edit ? editsFromWorkspaceEdit(resolved.edit, localPath(project)) : null;
        },
      });
    }
  }
  return found;
}
