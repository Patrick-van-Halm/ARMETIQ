import { resolve } from "node:path";
import { SymbolLookupError } from "./code-navigation.js";
import { utf16Column } from "./lsp-locations.js";
import { selectServer } from "./lsp-servers.js";

// Keep hierarchy items (including server-private data) on their originating connection.
// Only project-relative, Git-listed locations may leave this adapter.
export function languageCalls(scope, navigator, requested, notes, signal) {
  const { external, approve } = navigator ?? {};
  const temporary = new Map();
  const lines = new Map();
  function location(project, path, position) {
    if (!position || !Number.isSafeInteger(position.line) || position.line < 0 ||
        !Number.isSafeInteger(position.character) || position.character < 0) return;
    let column = position.character;
    if (project.server.byteColumns || project.server.diskUtf32Navigation) {
      if (!lines.has(path)) {
        if (lines.size >= 32) lines.clear();
        lines.set(path, scope.read(path)?.split(/\r\n|\r|\n/));
      }
      column = utf16Column(lines.get(path)?.[position.line], column, project.server.byteColumns);
    }
    return { path, line: position.line + 1, column: column + 1 };
  }
  function nodeFor(project, item) {
    if (typeof item?.name !== "string" || !item.name || typeof item.uri !== "string" || !item.uri.startsWith("file:")) return;
    let path;
    try {
      path = scope.fromAbsolute(project.filePath(item.uri));
    } catch {
      return;
    }
    if (!path || !scope.files.has(path) || scope.pathProblem(path)) return;
    const at = location(project, path, item.selectionRange?.start);
    if (at) return { ...at, name: item.name, item, project };
  }
  return {
    backend(path) {
      const id = selectServer(scope.root, resolve(scope.root, path), external?.servers ?? {}, requested);
      if (requested && !id) throw new SymbolLookupError("Selected server does not handle this file. Use code action=servers with the path.");
      return id;
    },
    async resolve({ path, symbol }) {
      if (!external) throw new SymbolLookupError("No language server session. Run trace in the project checkout session.");
      const { project, items } = await external.run({ action: "graphTrace", path: resolve(scope.root, path), symbol, server: requested }, signal, approve, temporary);
      if (items.length !== 1) throw new SymbolLookupError(`Ambiguous call hierarchy for ${symbol} in ${path}.`);
      const candidates = items.map(item => nodeFor(project, item)).filter(node => node?.path === path);
      if (!candidates.length) throw new SymbolLookupError(`No supported call hierarchy location for ${symbol} in ${path}.`);
      return candidates;
    },
    async outgoing(node, examine) {
      const { project, item } = node;
      const calls = await external.navigationRequest(
        () => project.client.request("callHierarchy/outgoingCalls", { item }, signal), project.server, signal,
      );
      const edges = [];
      for (const call of calls ?? []) {
        signal.throwIfAborted();
        if (!examine()) break;
        const target = nodeFor(project, call?.to);
        if (!target) {
          notes.add("Unresolved or excluded LSP targets outside the supported workspace scan were not followed.");
          continue;
        }
        // One witness per destination is sufficient, but charge each inspected range to the budget.
        let site;
        for (const [i, range] of (call.fromRanges ?? []).entries()) {
          if (i && !examine()) return edges;
          site = location(project, node.path, range?.start);
          if (site) break;
        }
        if (site) edges.push({ target, site });
        else notes.add("The language server omitted a call site; that edge was not followed.");
      }
      return edges;
    },
    close() {
      for (const project of temporary.values()) project.client.close();
    },
  };
}
