import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import {
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  truncateHead,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CodeNavigator, findTsServer } from "./code-navigation.js";
import { registerCodeTool } from "./code-tool.js";
import { auditInstructions } from "./instruction-audit.js";
import { localContracts } from "./local-contracts.js";
import { LspNavigator } from "./lsp-navigation.js";
import { offerLanguageServerSetup } from "./lsp-install.js";
import { installedServers } from "./lsp-servers.js";
import { MutationChecker } from "./mutation-check.js";
import { outputStyle } from "./output-style.js";
import { ripgrepOptions, searchWithRipgrep, workspacePath } from "./ripgrep-options.js";
import { clipScriptOutput, plainCodemodeResult } from "./codemode-output.js";
import { enclosingBlocks } from "./enclosing-blocks.js";
import { registerFileTools } from "./file-tools.js";
import { registerWorkspaceTools } from "./workspace-tools.js";
import { exposure } from "./tool-exposure.js";
import { readRule, reviseSystemMessages, scopeRule, turnRule } from "./tool-declarations.js";

const sourceFiles = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const outlineAfterLines = 300;
const outlineAfterBytes = 4 * 1024;
const condenseAfterChars = 6_000;
const exactDiagnostic = /\bTS\d{4}:|^\s*(?:error\[E\d+\]|(?:error|warning):|diagnostic\s*[:=])|\b\S+\.(?:[cm]?[jt]sx?|rs)(?::\d+|\(\d+)|\bCommand exited with code \d+/i;
const testSummary = /^\s*(?:not ok\b|# (?:tests|pass|fail|cancelled|skipped|todo)\s+\d+|(?:Test Suites|Tests|Snapshots):)/i;
const signalLine = /\b(errors?|warnings?|failed|failures?|fatal|panic|panicked|exception|traceback)\b|^\s*at .+:\d+/i;

// A lone file-viewing command, optionally after cd. Pipes, redirects, and substitutions are left alone.
const fileView = /^\s*(?:cd\s+[^;&|]+&&\s*)?(?:cat|head|tail|nl|more|less|Get-Content|gc|sed\s+-n\s+\S+)(?:\s+[^\s|;&<>`$()]+)+\s*$/i;

export const isFileView = (command) => typeof command === "string" && fileView.test(command);

const textOf = (content) =>
  content.every((block) => block.type === "text") ? content.map((block) => block.text).join("") : null;
const replace = (text) => ({ content: [{ type: "text", text }] });

function collapseRepeated(lines) {
  const rows = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (!line.trim()) continue;
    let repeats = 1;
    while (lines[i] === line) { repeats++; i++; }
    rows.push(repeats === 1 ? line : `${line} [×${repeats}]`);
  }
  return rows.join("\n");
}

export function condenseOutput(text, save, status) {
  if (text.length <= condenseAfterChars) return null;
  const lines = text.split("\n");
  const head = lines[0].slice(0, 180).trimEnd();
  const tail = collapseRepeated(lines.slice(-5)).slice(-520).trimStart();
  const recoveryPointer = /^\s*recovery(?:[ _-](?:file|record|log|path))?\s*[:=]\s*\S/i;
  const recoveryHint = /^\s*next[ _-](?:action|step)\s*[:=]\s*\S/i;
  const signals = new Set();
  const pointer = lines.find((line) => recoveryPointer.test(line))?.trim().slice(0, 320);
  // Keep the recovery reference even when diagnostics fill their preview budget.
  if (pointer && !head.includes(pointer) && !tail.includes(pointer)) signals.add(pointer);
  let size = signals.size ? pointer.length + 1 : 0;
  for (const pattern of [exactDiagnostic, recoveryPointer, recoveryHint, testSummary, signalLine]) {
    for (const line of lines) {
      if (!pattern.test(line)) continue;
      const snippet = line.trim().slice(0, 320);
      if (signals.has(snippet) || head.includes(snippet) || tail.includes(snippet)) continue;
      if (size + snippet.length + 1 > 1_450) break;
      signals.add(snippet);
      size += snippet.length + 1;
    }
  }
  const path = save(text);
  if (!path) return null;
  return [
    `${status ? `${status} · ` : ""}Preview of ${text.length} characters`,
    `Full log: ${path} (grep or read; do not rerun for output)`,
    head,
    ...(signals.size ? ["Diagnostics:", ...signals] : []),
    "[Output omitted]",
    tail,
  ].filter(Boolean).join("\n");
}

export function groupGrep(text, fileName) {
  const lines = text.split("\n");
  if (lines.length < 10) return null;
  const groups = new Map();
  const notes = [];
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("[")) {
      notes.push(line);
      continue;
    }
    let start = 0;
    let markers;
    if (fileName) {
      const path = [`./${fileName}`, `.\\${fileName}`, fileName].find((value) =>
        line.startsWith(`${value}:`) || line.startsWith(`${value}-`));
      if (!path) return null;
      start = path.length;
      markers = /^(?::(\d+):|-(\d+)-)/.exec(line.slice(start));
    } else {
      const possible = [...line.matchAll(/:(\d+):|-(\d+)-/g)];
      if (possible.length !== 1 || !possible[0].index) return null;
      [markers] = possible;
      start = markers.index;
    }
    if (!markers) return null;
    const [marker, hit, context] = markers;
    const path = line.slice(0, start);
    // Pi's grep adds a space after the marker; raw ripgrep output (fileName set) does not.
    const rest = line.slice(start + marker.length);
    const body = fileName ? rest : rest.replace(/^ /, "");
    if (!groups.has(path)) groups.set(path, []);
    groups.get(path).push(`  ${hit ?? `${context}-`}: ${body}`);
  }
  const grouped = [...[...groups].flatMap(([path, rows]) => [path, ...rows]), ...notes].join("\n");
  return grouped.length < text.length ? grouped : null;
}

function registerDiscoveryTools(pi, cwd) {
  const grep = createGrepToolDefinition(cwd);
  const find = createFindToolDefinition(cwd);
  const ls = createLsToolDefinition(cwd);
  const tools = [
    [grep, "Search file contents. Returns matching lines with paths and line numbers. Respects .gitignore by default. Pass options for ripgrep flags or compact modes like -l and -c."],
    [find, "Find files by glob. Returns paths relative to the search directory. Respects .gitignore."],
    [ls, "List one directory alphabetically, including dotfiles. Directories end with '/'."],
  ];
  for (const [tool, description] of tools) {
    pi.registerTool({
      ...tool,
      description: `${description} Start with a small limit. If clipped, narrow the path or pattern.`,
      parameters: Type.Object({
        ...tool.parameters.properties,
        path: Type.Optional(Type.String({ minLength: 1, description: "Narrowest known scope; defaults to current directory." })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "Maximum results (default 20)." })),
        ...(tool.name === "grep" && {
          context: Type.Optional(Type.Integer({ minimum: 0, maximum: 2, description: "Lines on either side of a match (default 0)." })),
          enclosing: Type.Optional(Type.Boolean({ description: "Show each match inside its whole enclosing function or block" })),
          options: ripgrepOptions,
        }),
      }),
      async execute(id, input, signal, onUpdate, ctx) {
        const { enclosing, ...rest } = input;
        const args = { ...rest, path: input.path ?? ".", limit: input.limit ?? 20 };
        if (tool.name === "grep" && args.options?.length) {
          return searchWithRipgrep(args, ctx?.cwd ?? cwd, signal);
        }
        const result = await tool.execute(id, enclosing ? { ...args, context: 0 } : args, signal, onUpdate, ctx);
        const text = textOf(result.content);
        if (result.isError || text === null) return result;
        if (enclosing) {
          const blocks = await enclosingBlocks(text, resolve(ctx?.cwd ?? cwd, args.path.replace(/^@/, "")));
          if (blocks) return { ...result, ...replace(blocks) };
        }
        const clipped = truncateHead(text, { maxBytes: 4096 });
        return clipped.truncated
          ? { ...result, ...replace(`${clipped.content}\n[Output clipped at 4 KiB. Narrow the path or pattern.]`) }
          : result;
      },
    });
  }
}

export default function (pi) {
  const cwd = process.cwd();
  registerDiscoveryTools(pi, cwd);
  registerFileTools(pi, cwd);
  registerWorkspaceTools(pi, cwd);
  const script = findTsServer(cwd);
  const navigator = script ? new CodeNavigator(script, cwd) : null;
  const servers = installedServers(cwd);
  const external = new LspNavigator(cwd, servers, navigator);
  const checker = navigator ? new MutationChecker(navigator, cwd) : null;
  const reads = new Map();
  let logs;

  function saveLog(text) {
    logs ??= mkdtempSync(join(tmpdir(), "armetiq-tool-output-"));
    const file = join(logs, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log`);
    writeFileSync(file, text, { mode: 0o600 });
    return file;
  }

  const setup = new AbortController();
  // Detect needed language servers when the project opens; install them only after one prompt.
  pi.on("session_start", (event, ctx) => {
    if (process.env.ARMETIQ_SUBAGENT_ROLE === "worker" || !["startup", "new", "resume"].includes(event.reason)) return;
    offerLanguageServerSetup({ cwd, servers, navigator: external, ctx, signal: setup.signal }).catch((error) => {
      if (!setup.signal.aborted) ctx.ui.notify(`Language server setup failed: ${error instanceof Error ? error.message : "unknown error"}`, "warning");
    });
  });
  pi.on("session_shutdown", async () => {
    setup.abort();
    navigator?.close();
    await external.close();
    if (logs) rmSync(logs, { recursive: true, force: true });
  });
  // A prompt section keeps the cached prefix, unlike replacing the whole system prompt.
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections ??= {};
    // Workers report to the orchestrator, which applies the user-facing reply format.
    if (process.env.ARMETIQ_SUBAGENT_ROLE !== "worker") event.systemPromptOptions.sections.response_style = outputStyle;
    // The read rule below and the edit and write descriptions cover Pi's own guidelines for them.
    for (const name of ["read", "edit", "write"]) delete event.systemPromptOptions.toolGuidelines?.[name];
    event.systemPromptOptions.promptGuidelines ??= [];
    // Deferred tools stay callable from codemode, so the rule names them too.
    const callable = [...pi.getActiveTools(), ...pi.getAllTools().filter((tool) => tool.exposure === "deferred").map((tool) => tool.name)];
    for (const rule of [readRule(callable), scopeRule, turnRule]) {
      if (!event.systemPromptOptions.promptGuidelines.includes(rule)) event.systemPromptOptions.promptGuidelines.push(rule);
    }
  });
  // Keep Pi's built-in schemas and execution; only change the declarations sent to the model.
  pi.on("context_with_system", ({ messages }) => ({ messages: reviseSystemMessages(messages, pi.getActiveTools()) }));
  // After compaction, earlier results are no longer in the model's context.
  pi.on("session_compact", () => reads.clear());

  function stillInContext(ctx, toolCallId) {
    return ctx.sessionManager.getBranch().some((entry) =>
      entry.type === "message" && entry.message?.role === "toolResult" && entry.message.toolCallId === toolCallId);
  }

  async function shrinkRead(event, ctx, text) {
    const { path, offset, limit, more, pattern } = event.input;
    if (typeof path !== "string" || more?.length || pattern) return undefined;
    const file = resolve(ctx.cwd, path.replace(/^@/, ""));
    const key = JSON.stringify([file, offset ?? null, limit ?? null]);
    const hash = createHash("sha256").update(text).digest("hex");
    const previous = reads.get(key);
    if (previous?.hash === hash && stillInContext(ctx, previous.toolCallId)) {
      return replace(`[Unchanged since earlier read of this ${offset || limit ? "range" : "file"}. Reuse it.]`);
    }
    if (navigator && offset === undefined && limit === undefined && sourceFiles.has(extname(file).toLowerCase()) &&
      Buffer.byteLength(text) >= outlineAfterBytes && text.split("\n").length > outlineAfterLines) {
      const outline = await navigator.outlineInfo(file, ctx.signal).catch(() => null);
      // One huge symbol would only force a second read of nearly the same text.
      if (outline?.text && outline.symbols >= 3 && outline.largest <= outline.lines * 0.6) {
        const preview = `${outline.text}\n[Outline only. Next: code action=body, or read offset+limit. Whole file: offset=1.]`;
        if (Buffer.byteLength(preview) < Buffer.byteLength(text)) return replace(preview);
      }
    }
    reads.set(key, { hash, toolCallId: event.toolCallId });
    return undefined;
  }

  const isShell = (name) => name === "bash" || name === "powershell";
  const isFileChange = (name) => name === "edit" || name === "write";

  pi.on("tool_call", async (event, ctx) => {
    if (isShell(event.toolName) && isFileView(event.input?.command)) {
      return { block: true, reason: "Use the read tool to view files (offset and limit for ranges), not a shell command." };
    }
    if (!checker || (isShell(event.toolName) && event.parentToolCallId)) return undefined;
    // A failed baseline must never block the user's change.
    try {
      if (isFileChange(event.toolName) && checker.supported(event.input?.path)) {
        await checker.before(event.toolCallId, event.input.path, ctx.signal);
      } else if (isShell(event.toolName)) await checker.beforeShell(event.toolCallId);
    } catch {
      checker.forget(event.toolCallId);
    }
    return undefined;
  });

  async function withLspNote(event, ctx, patch) {
    if (!checker) return patch;
    let note = null;
    if (isShell(event.toolName)) note = await checker.afterShell(event.toolCallId, ctx.signal);
    else if (isFileChange(event.toolName) && checker.supported(event.input?.path)) {
      if (event.isError) checker.forget(event.toolCallId);
      else note = await checker.after(event.toolCallId, event.input.path, ctx.signal);
    }
    if (!note) return patch;
    return {
      ...patch,
      content: [...(patch?.content ?? event.content), { type: "text", text: `\n${note}` }],
      ...(patch?.content ? {} : { structuredContent: event.structuredContent }),
    };
  }

  pi.on("tool_result", async (event, ctx) => {
    const text = textOf(event.content);
    // A failed command is where long logs matter most, so it is condensed too.
    if (isShell(event.toolName)) {
      // Codemode needs Pi's original structured shell result, including non-zero exits.
      if (event.parentToolCallId) return undefined;
      const exitCode = event.structuredContent?.exit_code;
      const status = Number.isInteger(exitCode) ? `Exit ${exitCode}` : event.isError ? "Command failed" : "Command succeeded";
      let output;
      try {
        output = text === null ? null : condenseOutput(text, (body) => event.structuredContent?.full_output_path ?? saveLog(body), status);
      } catch {
        output = `[Could not save a recovery log. Original tool output follows.]\n${text}`;
      }
      return withLspNote(event, ctx, output ? { ...replace(output), structuredContent: event.structuredContent } : undefined);
    }
    if (isFileChange(event.toolName)) return withLspNote(event, ctx, undefined);
    if (event.toolName === "grep" && event.isError && event.parentToolCallId && text && /^(?:rg: )?(?:regex parse error:|PCRE2: error compiling pattern)/i.test(text)) {
      return replace(`${text}\nUse literal: true for exact text. For a regex in codemode, use a String.raw template or double each backslash in a JS string.`);
    }
    if (text === null || event.isError || event.parentToolCallId) return undefined;
    if (event.toolName === "read") return shrinkRead(event, ctx, text);
    if (event.toolName === "codemode") {
      const plain = plainCodemodeResult(text);
      return plain === undefined ? undefined : replace(clipScriptOutput(plain, saveLog));
    }
    if (event.toolName === "grep") {
      const options = event.input?.options;
      const scope = event.input?.path;
      const literalFile = options?.length === 1 && (options[0] === "-F" || options[0] === "--fixed-strings")
        && typeof scope === "string" ? workspacePath(ctx?.cwd ?? cwd, resolve(ctx?.cwd ?? cwd, scope.replace(/^@/, ""))) : undefined;
      if ((options?.length && !literalFile) || event.input?.enclosing) return undefined;
      const grouped = groupGrep(text, literalFile);
      return grouped ? replace(grouped) : undefined;
    }
    return undefined;
  });

  registerCodeTool(pi, cwd, navigator, external, servers);
  pi.registerTool({
    name: "instructions_audit",
    exposure: exposure("instructions_audit"),
    label: "Audit agent instructions",
    description: "Check AGENTS.md, CLAUDE.md, GEMINI.md and Copilot, Cursor, Windsurf, Cline or Kiro rules against this checkout: missing paths, npm scripts absent from package.json, symbols no longer in source, size and lines repeated across files. Read-only.",
    promptSnippet: "Find stale references in agent instruction files",
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: "One instruction file; defaults to all" })),
    }),
    async execute(_id, { path }) {
      return { content: [{ type: "text", text: await auditInstructions(cwd, path) }], details: {} };
    },
  });
  pi.registerTool({
    name: "api_contracts",
    exposure: exposure("api_contracts"),
    label: "API contracts",
    description: "Scan this checkout for HTTP routes and calls, environment variables and message topics: which calls match a route, which have none, the host or base URL each unmatched or external call targets, and routes nothing calls. Read-only text scan.",
    promptSnippet: "Map HTTP routes, calls and their destinations",
    parameters: Type.Object({}),
    async execute(_id, _input, signal) {
      const { text, isError } = await localContracts(cwd, signal);
      return { content: [{ type: "text", text }], details: {}, isError };
    },
  });
}
