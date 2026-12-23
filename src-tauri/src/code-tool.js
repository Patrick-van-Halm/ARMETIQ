import { statSync } from "node:fs";
import { Type } from "typebox";
import { affectedTests } from "./affected-tests.js";
import { runCodeAction } from "./code-actions.js";
import { languageServerBackend, typescriptBackend } from "./code-backends.js";
import { SymbolLookupError } from "./code-navigation.js";
import { describeServers } from "./lsp-discovery.js";
import { selectServer } from "./lsp-servers.js";
import { findAstGrep, structuralSearch } from "./structural-search.js";
import { exposure } from "./tool-exposure.js";

export function serverApproval(ctx) {
  return ctx?.hasUI ? (label, root, reason, requestSignal) => ctx.ui.confirm(
    `armetiq-code-trust:Allow ${label} for this project?`,
    `${reason}\n\nProject: ${root}\n\nOnly approve projects you trust. This choice lasts for this session.`,
    { signal: requestSignal },
  ) : undefined;
}

const sharedActions = new Set(["callers", "callees", "implementations", "context", "rename", "fixes", "fix"]);
const fileActions = new Set(["outline", "diagnostics", "fixes", "fix"]);
const actions = ["servers", "outline", "find", "body", "references", "callers", "callees", "implementations", "context", "diagnostics", "rename", "fixes", "fix", "tests", "pattern"];

function result(text, isError = false) {
  return { content: [{ type: "text", text }], details: {}, ...(isError && { isError }) };
}

export function registerCodeTool(pi, cwd, navigator, external, servers, setup) {
  const ansibleDefinition = Boolean(servers.ansible || setup);
  let astGrep;
  pi.registerTool({
    name: "code",
    exposure: exposure("code"),
    label: "Code navigation",
    description: "Semantic code navigation and refactoring. By symbol: find, body, references, callers, callees, implementations, context (body, callers and callees). " +
      "By path: outline, diagnostics, fixes (quick fixes, organize imports). rename(symbol, newName) and fix(path, title) preview; apply=true writes. " +
      "tests(path?) lists tests affected by changes; pattern(pattern, language?, path?) runs ast-grep; servers(path?) lists language backends. " +
      `Pass the defining file as path when known; required outside JS/TS. Use grep for text.${ansibleDefinition ? " Ansible: definition(path,line,column) with server=ansible." : ""}`,
    promptSnippet: "Look up symbols, callers and usages; preview renames and quick fixes; find affected tests",
    parameters: Type.Object({
      action: Type.Union([...actions, ...(ansibleDefinition ? ["definition"] : [])].map((name) => Type.Literal(name))),
      symbol: Type.Optional(Type.String({ description: "Name, or Container.name" })),
      path: Type.Optional(Type.String({ description: "Source file; a folder for servers, tests and pattern" })),
      server: Type.Optional(Type.String({ description: "Backend ID from servers; typescript bypasses Deno" })),
      newName: Type.Optional(Type.String({ minLength: 1, description: "New name for rename" })),
      title: Type.Optional(Type.String({ minLength: 1, description: "Code action title from fixes" })),
      apply: Type.Optional(Type.Boolean({ description: "Write the change instead of previewing it" })),
      // aislop-ignore-next-line ai-slop/console-leftover -- example ast-grep pattern inside a description string, not a call.
      pattern: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000, description: "ast-grep pattern, e.g. console.log($A)" })),
      language: Type.Optional(Type.String({ description: "ts, rust, python, ..." })),
      ...(ansibleDefinition ? {
        line: Type.Optional(Type.Integer({ minimum: 1, description: "1-based line for definition." })),
        column: Type.Optional(Type.Integer({ minimum: 1, description: "1-based UTF-16 column for definition." })),
      } : {}),
      skip: Type.Optional(Type.Integer({ minimum: 0, description: "Results to skip when paging" })),
    }),
    async execute(_id, input, signal, _update, ctx) {
      const { action, symbol, path, line, column, skip = 0, server } = input;
      try {
        // A working TypeScript navigator must not wait on unrelated install prompts.
        if (setup && action !== "tests" && action !== "pattern" &&
            (action === "servers" || !navigator || (path && selectServer(cwd, path, servers, server) !== "typescript"))) {
          await setup(ctx, signal);
          signal?.throwIfAborted();
        }
        if (action === "servers") return result(await describeServers(cwd, path, servers, Boolean(navigator), signal));
        if (action === "tests") return result(await affectedTests({ cwd, path, navigator, signal }));
        if (action === "pattern") {
          if (!input.pattern) return result("pattern needs pattern.", true);
          astGrep ??= findAstGrep(cwd);
          return result(await structuralSearch({ program: astGrep, cwd, pattern: input.pattern, language: input.language, path, signal }));
        }
        if (action === "definition" && server !== "ansible") return result("Definition lookup currently requires server=ansible.", true);
        if ((fileActions.has(action) || (server && server !== "typescript")) && !path) {
          return result(`${action} needs path.`, true);
        }
        if (!fileActions.has(action) && action !== "definition" && !symbol) return result(`${action} needs symbol.`, true);
        const shared = (backend) => runCodeAction({ ...input, cwd, backend, label: (file) => external.label(file), signal });
        if (path) {
          const id = selectServer(cwd, path, servers, server);
          if (!id && !server) return result("No native language server profile for that file type. Use read or grep.", true);
          if (id !== "typescript") {
            const approve = serverApproval(ctx);
            if (sharedActions.has(action)) return result(await shared(languageServerBackend(external, { path, symbol, server }, signal, approve)));
            return result(await external.run({ action, path, symbol, line, column, skip, server }, signal, approve));
          }
        }
        if (!navigator) return result("JS/TS needs workspace TypeScript and tsconfig.json. Use code action=servers with a path to see your options.", true);
        if (sharedActions.has(action)) return result(await shared(typescriptBackend(navigator, { symbol, path }, signal)));
        if (action === "diagnostics") {
          const file = navigator.file(path);
          if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return result("Pass an existing source file for diagnostics.", true);
          const rows = await navigator.diagnostics(file, signal);
          const text = rows.slice(0, 50).map(({ file, line, column, code, text }) => `${navigator.label(file)}:${line}:${column} TS${code} ${text}`);
          if (rows.length > 50) text.push("[Showing first 50 diagnostics.]");
          return result(text.join("\n") || "No TypeScript diagnostics for this file.");
        }
        if (action === "outline") return result((await navigator.outline(path, signal)) ?? "No symbols found.");
        const text = action === "find" ? await navigator.find(symbol, path, signal)
          : action === "body" ? await navigator.body(symbol, path, signal)
            : await navigator.references(symbol, path, skip, signal);
        return result(text);
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof SymbolLookupError) return result(error.message, true);
        const operation = action === "servers" ? "discovery" : "lookup";
        return result(`Language server ${operation} failed: ${error instanceof Error ? error.message : "unknown error"}. Use read or grep, and treat matches as text only.`, true);
      }
    },
  });
}
