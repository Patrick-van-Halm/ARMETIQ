// Read and edit wrappers. Pi's own read and edit run each file; these add read's `more` list, a
// per-file `pattern`, line numbers on ranges and a head-and-tail view of long files, and a per-edit
// path, so paired lookups and multi-file changes take one call instead of a script or a second
// turn. Both are declared as small additions to keep every request lean.
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createEditToolDefinition, createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { byFile, editAnchorHint, headTail, message, missingManifestHint, numberRange, parseRange, patternView } from "./read-views.js";
import { checkoutLogPath } from "./run-output.js";
import { redactTranscriptText } from "./transcript-redaction.js";

const textOf = (content) => content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
const rangeLabel = ({ path, offset, limit, pattern }) =>
  pattern ? `${path} /${pattern}/` : offset || limit ? `${path}:${offset ?? 1}${limit ? `-${(offset ?? 1) + limit - 1}` : "+"}` : path;
const withText = (result, text) => ({ ...result, content: [{ type: "text", text }], structuredContent: text });
const viewFileBytes = 1024 * 1024;

async function readViewFile(path, signal) {
  signal?.throwIfAborted();
  const info = await stat(path);
  if (!info.isFile() || info.size > viewFileBytes) return null;
  const chunks = [];
  let bytes = 0;
  // Bound the read even if the file grows between stat and open.
  for await (const chunk of createReadStream(path, { end: viewFileBytes, signal })) {
    bytes += chunk.length;
    if (bytes > viewFileBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function registerRead(pi, cwd) {
  const read = createReadToolDefinition(cwd);
  const fileText = (path, ctx, signal) => readViewFile(resolve(ctx?.cwd ?? cwd, path.replace(/^@/, "")), signal);

  // One file: matches of a pattern, a numbered range, a head-and-tail view of a long file, or Pi's read.
  async function readOne(id, { pattern, ...item }, signal, onUpdate, ctx) {
    const log = checkoutLogPath(item.path);
    try {
      if (pattern) {
        const source = await fileText(log ?? item.path, ctx, signal);
        if (source === null) throw new Error("Pattern reads require a regular file of at most 1 MiB. Use grep instead.");
        return withText({ details: {} }, patternView(log ? redactTranscriptText(source) : source, item.path, pattern));
      }
      const result = await read.execute(id, log ? { ...item, path: log } : item, signal, onUpdate, ctx);
      if (result.content.some((block) => block.type !== "text")) return result;
      if (log || item.offset || item.limit) {
        const text = textOf(result.content);
        return withText(log ? { details: {} } : result, item.offset || item.limit
          ? numberRange(log ? redactTranscriptText(text) : text, item.offset ?? 1)
          : redactTranscriptText(text).replaceAll(log, item.path));
      }
      const source = result.details?.truncation
        ? await fileText(item.path, ctx, signal).catch((error) => {
          if (signal?.aborted) throw error;
          return null;
        })
        : textOf(result.content);
      const view = source === null ? null : headTail(source);
      return view ? withText(result, view) : result;
    } catch (error) {
      throw missingManifestHint(item.path, error);
    }
  }

  pi.registerTool({
    ...read,
    parameters: Type.Object({
      ...read.parameters.properties,
      pattern: Type.Optional(Type.String()),
      more: Type.Optional(Type.Array(Type.String())),
    }),
    async execute(id, input, signal, onUpdate, ctx) {
      const { more, ...first } = input;
      if (!more?.length) return readOne(id, first, signal, onUpdate, ctx);
      const parts = [];
      const content = [];
      let failed = 0;
      for (const item of [first, ...more.map((spec) => (typeof spec === "string" ? parseRange(spec) : spec))]) {
        content.push({ type: "text", text: `==> ${rangeLabel(item)} <==` });
        try {
          const result = await readOne(id, item, signal, undefined, ctx);
          parts.push(result);
          content.push(...result.content);
        } catch (error) {
          if (signal?.aborted) throw error;
          failed++;
          content.push({ type: "text", text: `Error: ${message(error)}` });
        }
      }
      if (failed === more.length + 1) throw new Error(textOf(content));
      return { content, details: parts[0]?.details, structuredContent: textOf(content) };
    },
  });
}

const replacement = Type.Object({
  oldText: Type.String(),
  newText: Type.String(),
  path: Type.Optional(Type.String()),
});

function editRecovery(error, input, snapshot) {
  const hint = editAnchorHint(error);
  if (hint === error || !snapshot || snapshot.length > viewFileBytes || snapshot.includes(0)) return hint;
  const index = Number(/^(?:Could not find|Found \d+ occurrences of) edits\[(\d+)\]/i.exec(message(error))?.[1] ?? 0);
  const oldText = input.edits?.[index]?.oldText;
  if (!oldText) return hint;

  const lines = snapshot.toString("utf8").replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const anchors = oldText.split(/\r\n|\r|\n/).map((line) => line.trim()).filter((line) => line.length >= 4).slice(0, 8);
  if (!anchors.length) return hint;
  const prefixes = anchors.filter((line) => line.length > 12).map((line) => line.slice(0, 12));
  const exact = [];
  const similar = [];
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (anchors.includes(line)) {
      exact.push(index);
      if (exact.length === 2) break;
    } else if (similar.length < 2 && (anchors.some((anchor) => line.includes(anchor)) ||
      prefixes.some((prefix) => line.startsWith(prefix)))) {
      similar.push(index);
    }
  }
  const nearby = new Set((exact.length ? exact : similar).flatMap((line) => [line - 1, line, line + 1]));
  const context = [...nearby].filter((line) => line >= 0 && line < lines.length).map((line) => {
    const clean = redactTranscriptText(lines[line]);
    return `${line + 1}: ${clean.length > 160 ? `${clean.slice(0, 160)}…` : clean}`;
  });
  return context.length ? new Error(`${message(hint)}\nPossible target lines in this file (re-read before retrying):\n${context.join("\n")}`, { cause: error }) : hint;
}

const digest = (value) => createHash("sha256").update(value).digest("hex");

function registerEdit(pi, cwd) {
  const edit = createEditToolDefinition(cwd);
  const prepare = edit.prepareArguments ?? ((args) => args);
  const receipts = new Map();
  async function executeEdit(id, input, signal, onUpdate, ctx) {
    const edits = Array.isArray(input.edits) ? input.edits.map(({ oldText, newText }) => [oldText, newText]) : [];
    const request = digest(JSON.stringify(edits));
    const replay = new Error("Edit already applied");
    let snapshot;
    // Observe the exact bytes Pi reads and writes, inside its own mutation queue. Never
    // infer success from newText appearing elsewhere or replace Pi's matching/write logic.
    const tracked = createEditToolDefinition(cwd, { operations: {
      access: (path) => access(path, constants.R_OK | constants.W_OK),
      async readFile(path) {
        snapshot = await readFile(path);
        signal?.throwIfAborted();
        const receipt = receipts.get(path);
        if (receipt) {
          if (receipt.postimage !== digest(snapshot)) receipts.delete(path);
          else if (receipt.request === request) throw replay;
        }
        return snapshot;
      },
      async writeFile(path, content) {
        receipts.delete(path);
        await writeFile(path, content, "utf8");
        if (receipts.size >= 32) receipts.delete(receipts.keys().next().value);
        receipts.set(path, { request, postimage: digest(content) });
      },
    } });
    try {
      return await tracked.execute(id, input, signal, onUpdate, ctx);
    } catch (error) {
      if (error === replay && !signal?.aborted) {
        return { content: [{ type: "text", text: `Already applied in ${input.path}; file unchanged.` }] };
      }
      if (signal?.aborted) throw error;
      throw editRecovery(error, input, snapshot);
    }
  }
  pi.registerTool({
    ...edit,
    parameters: Type.Object({
      ...edit.parameters.properties,
      edits: Type.Array(replacement),
    }),
    prepareArguments: prepare,
    async execute(id, input, signal, onUpdate, ctx) {
      const files = Array.isArray(input.edits) ? byFile(input.path, input.edits) : [input];
      if (files.length < 2) return executeEdit(id, files[0] ?? input, signal, onUpdate, ctx);
      const done = [];
      const diffs = [];
      let details;
      for (const item of files) {
        try {
          const result = await executeEdit(id, { path: item.path, edits: item.edits }, signal, undefined, ctx);
          details ??= result.details;
          if (result.details?.diff) diffs.push(result.details.diff);
          done.push(textOf(result.content));
        } catch (error) {
          // Files are written one at a time, so the error says which ones already changed.
          const applied = done.length ? `Earlier files: ${done.join(" ")}\n` : "No earlier file edits completed.\n";
          const retry = done.length ? "\nFix this error and retry only the failed and remaining files." : "";
          throw new Error(`${applied}Failed on ${item.path}: ${message(error)}${retry}`, { cause: error });
        }
      }
      return { content: [{ type: "text", text: done.join("\n") }], details: details && { ...details, diff: diffs.join("\n") } };
    },
  });
}

export function registerFileTools(pi, cwd) {
  registerRead(pi, cwd);
  registerEdit(pi, cwd);
}
