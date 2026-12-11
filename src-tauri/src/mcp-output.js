import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Type } from "typebox";
import { compactJsonTable, compactPreview, literalPattern, search as findExcerpts } from "./output-excerpts.js";
import { exposure } from "./tool-exposure.js";
import { redactTranscriptText } from "./transcript-redaction.js";

const pageSize = 2_000;
const maxPageSize = 20_000;
const keptOutputs = 30;

// Escapes a search that is not a valid regular expression so it still matches literally.
function pattern(search) {
  try {
    return new RegExp(search, "gi");
  } catch {
    return literalPattern(search);
  }
}

export function page(text, offset, limit, preview = false) {
  const end = Math.min(text.length, offset + limit);
  const next = end < text.length ? `, next offset ${end}` : "";
  const body = text.slice(offset, end);
  return `[chars ${offset}–${end} of ${text.length}${next}]\n${preview ? compactPreview(body) : body}`;
}

export function search(text, query, offset, context, limit = pageSize) {
  const { hits, next, count } = findExcerpts(text, pattern(query), offset, context, limit);
  if (!hits.length) return `[No matches for ${JSON.stringify(query)} from offset ${offset} in ${text.length} chars]`;
  const more = next === undefined ? "" : `; more from offset ${next}`;
  return `[${count} matches in ${text.length} chars${more}]\n${hits.join("\n---\n")}`;
}

// Long MCP results reach the model one page at a time; the rest stays here for paging and search.
export default function (pi) {
  const outputs = new Map();

  pi.on("session_shutdown", () => outputs.clear());

  pi.on("tool_result", async (event) => {
    const { details } = event;
    // Codemode scripts reduce MCP results themselves and need them whole.
    if (event.parentToolCallId || typeof details?.server !== "string" || typeof details?.tool !== "string") return undefined;
    const texts = event.content.filter((block) => block.type === "text");
    let text = texts.map((block) => block.text).join("\n");
    if (typeof details.fullOutputPath === "string") {
      text = await readFile(details.fullOutputPath, "utf8").catch(() => text);
    }
    text = redactTranscriptText(text);
    // Resumed conversations retain old IDs, but not their in-memory captures.
    const id = randomUUID();
    const note = `\n[mcp_output id=${id}: search or page without repeating the call.]`;
    const nonText = event.content.filter((block) => block.type !== "text");
    const table = !event.isError && !nonText.length && texts.length === 1
      ? compactJsonTable(text, Math.min(text.length, pageSize) - note.length - 6) : null;
    if (!table && text.length <= pageSize) return undefined;
    outputs.set(id, text);
    if (outputs.size > keptOutputs) outputs.delete(outputs.keys().next().value);
    return {
      content: [
        { type: "text", text: (table ? `TOON\n${table}` : page(text, 0, pageSize, true)) + note },
        ...nonText,
      ],
      ...(table && { structuredContent: event.structuredContent }),
    };
  });

  pi.registerTool({
    name: "mcp_output",
    exposure: exposure("mcp_output"),
    label: "Read MCP output",
    description: "Page or search a long MCP tool result by its output id instead of calling the tool again. offset/limit are character positions. search is a case-insensitive regular expression; matches show their offset and surrounding context.",
    promptSnippet: "Page or search long MCP results",
    parameters: Type.Object({
      id: Type.String({ description: "Output id from the MCP result" }),
      offset: Type.Optional(Type.Integer({ minimum: 0, description: "Character to start from" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: maxPageSize, description: `Characters to return (default ${pageSize})` })),
      search: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: "Regular expression to find" })),
      context: Type.Optional(Type.Integer({ minimum: 0, maximum: 2_000, description: "Characters around each match (default 200)" })),
    }),
    async execute(_id, { id, offset = 0, limit = pageSize, search: query, context = 200 }) {
      const text = outputs.get(id);
      if (text === undefined) {
        return { content: [{ type: "text", text: `Output ${id} is no longer available. Run the MCP tool again.` }], details: {}, isError: true };
      }
      return { content: [{ type: "text", text: query ? search(text, query, offset, context, Math.max(150, limit)) : page(text, offset, limit) }], details: {} };
    },
  });
}
