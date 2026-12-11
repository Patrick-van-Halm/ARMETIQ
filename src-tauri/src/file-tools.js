// Read and edit wrappers. Pi's own read and edit run each file; these add read's `more` list, a
// per-file `pattern`, line numbers on ranges and a head-and-tail view of long files, and a per-edit
// path, so paired lookups and multi-file changes take one call instead of a script or a second
// turn. Both are declared as small additions to keep every request lean.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createEditToolDefinition, createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { byFile, editAnchorHint, headTail, message, missingManifestHint, numberRange, parseRange, patternView } from "./read-views.js";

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
    try {
      if (pattern) {
        const source = await fileText(item.path, ctx, signal);
        if (source === null) throw new Error("Pattern reads require a regular file of at most 1 MiB. Use grep instead.");
        return withText({ details: {} }, patternView(source, item.path, pattern));
      }
      const result = await read.execute(id, item, signal, onUpdate, ctx);
      if (result.content.some((block) => block.type !== "text")) return result;
      if (item.offset || item.limit) return withText(result, numberRange(textOf(result.content), item.offset ?? 1));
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

function registerEdit(pi, cwd) {
  const edit = createEditToolDefinition(cwd);
  const prepare = edit.prepareArguments ?? ((args) => args);
  async function executeEdit(...args) {
    try {
      return await edit.execute(...args);
    } catch (error) {
      throw editAnchorHint(error);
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
          const applied = done.length ? `Already applied: ${done.join(" ")}\n` : "No earlier file edits completed.\n";
          const retry = done.length ? "\nDo not retry the already-applied edits." : "";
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
