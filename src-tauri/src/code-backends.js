import { tsCalls, tsCodeActions, tsImplementations, tsRename } from "./ts-actions.js";

// Adapters that give code-actions.js one interface over the TypeScript server and other language servers.
export function typescriptBackend(navigator, { symbol, path }, signal) {
  return {
    body: () => navigator.body(symbol, path, signal),
    calls: (direction) => tsCalls(navigator, symbol, path, direction, signal),
    implementations: () => tsImplementations(navigator, symbol, path, signal),
    rename: (newName) => tsRename(navigator, symbol, path, newName, signal),
    codeActions: () => tsCodeActions(navigator, path, signal),
    async afterWrite(files) {
      const rows = [];
      for (const file of files.filter((entry) => /\.[cm]?[jt]sx?$/.test(entry)).slice(0, 25)) {
        rows.push(...await navigator.diagnostics(file, signal));
      }
      if (!rows.length) return `[TypeScript: no errors in ${files.length} changed file${files.length === 1 ? "" : "s"}.]`;
      return [`[TypeScript: ${rows.length} errors in changed files, including any that existed before.]`,
        ...rows.slice(0, 20).map(({ file, line, column, code, text }) => `${navigator.label(file)}:${line}:${column} TS${code} ${text}`)].join("\n");
    },
  };
}

export function languageServerBackend(external, input, signal, approve) {
  const run = (action, extra = {}) => external.run({ ...input, action, ...extra }, signal, approve);
  return {
    body: () => run("body"),
    calls: (direction) => run(direction),
    implementations: () => run("implementations"),
    rename: (newName) => run("rename", { newName }),
    codeActions: async () => (await run("fixes")).actions,
    async afterWrite(files) {
      await external.sync(files, signal);
      return "[Language server documents updated. Run code action=diagnostics or the project checks to verify.]";
    },
  };
}
