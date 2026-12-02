import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "typebox";
import { exposure } from "./tool-exposure.js";

const pageSize = 12_000;
const matchPageSize = 2_000;
const maxDocumentSize = 512 * 1024;

function excerptLine(line, index, match) {
  const start = match && line.length > 400 ? Math.max(0, match.index - 100) : 0;
  const end = match && line.length > 400 ? Math.min(line.length, match.index + match[0].length + 100) : Math.min(line.length, 400);
  return `${index + 1}: ${start ? "[…] " : ""}${line.slice(start, end)}${end < line.length ? " […]" : ""}`;
}

function matchingLines(lines, query, startLine) {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const rows = [];
  let shownThrough = startLine - 2;
  let size = 0;
  for (let index = startLine - 1; index < lines.length; index++) {
    const match = pattern.exec(lines[index]);
    if (!match) continue;
    const preceding = index - 1 > shownThrough && lines[index - 1]?.trim();
    const following = lines[index + 1]?.trim() && !pattern.test(lines[index + 1]);
    const row = [
      ...(preceding ? [excerptLine(lines[index - 1], index - 1)] : []),
      excerptLine(lines[index], index, match),
      ...(following ? [excerptLine(lines[index + 1], index + 1)] : []),
    ].join("\n");
    if (size + row.length + 1 > matchPageSize) return { rows, nextLine: index + 1 };
    rows.push(row);
    shownThrough = index + (following ? 1 : 0);
    size += row.length + 1;
  }
  return { rows, nextLine: null };
}

export const armetiqGuide = [
  "ARMETIQ uses the Pi engine over RPC. For engine/tool questions, consult pi_docs (index.md if unsure); terminal UI features may not apply.",
  "Settings manages providers, global/workspace skills and MCP. Stacks have per-member skills and no MCP. Changes apply to new engine sessions; restart ARMETIQ for open sessions.",
  "Install extensions, start MCP servers or change agent settings only on explicit request. Never read or expose credential files for setup.",
  "Before useful tool batches, briefly tell the user what changed or what comes next and why. Use assistant text, not tool output; no private reasoning or call-by-call narration.",
].join("\n");

export default function (pi) {
  const engine = process.env.ARMETIQ_PI_INSTALL;
  if (!process.env.ARMETIQ_STACK_MANIFEST) {
    pi.on("before_agent_start", (event) => {
      event.systemPromptOptions.sections ??= {};
      event.systemPromptOptions.sections.armetiq_guide = process.env.ARMETIQ_SUBAGENT_ROLE === "worker"
        ? "Consult pi_docs for Pi engine questions; terminal UI features may not apply. Install extensions, start MCP servers or change agent settings only on explicit user request. Never read or expose credential files for setup."
        : armetiqGuide;
    });
  }

  pi.registerTool({
    name: "pi_docs",
    exposure: exposure("pi_docs"),
    label: "Read Pi documentation",
    description: "Read the installed Pi engine reference. For a known option, command, or exact phrase, pass a literal query (CLI flags are in cli.md). Omit query to read surrounding lines or browse index.md. Continue with nextLine.",
    parameters: Type.Object({
      page: Type.Optional(Type.String({ pattern: "^[a-z0-9-]+\\.md$", maxLength: 100 })),
      startLine: Type.Optional(Type.Integer({ minimum: 1 })),
      query: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "Case-insensitive literal text to find in this page." })),
    }),
    async execute(_id, { page = "index.md", startLine = 1, query }) {
      const error = (text) => ({ content: [{ type: "text", text }], details: {}, isError: true });
      if (!engine || !/^[a-z0-9-]+\.md$/.test(page) || !Number.isSafeInteger(startLine) || startLine < 1) {
        return error("Supply a bundled Markdown filename and a positive starting line.");
      }
      try {
        const install = await realpath(engine);
        const docs = join(install, "docs");
        if (!(await lstat(docs)).isDirectory() || await realpath(docs) !== docs) {
          return error("Bundled Pi documentation is unavailable.");
        }
        const path = join(docs, page);
        const stat = await lstat(path);
        if (!stat.isFile() || stat.size > maxDocumentSize || await realpath(path) !== path) {
          return error("This is not a readable bundled Pi document.");
        }
        const lines = (await readFile(path, "utf8")).split(/\r?\n/);
        if (startLine > lines.length) return error(`${page} has only ${lines.length} lines.`);
        if (query) {
          const { rows, nextLine } = matchingLines(lines, query, startLine);
          const heading = `${page}: ${rows.length ? `${rows.length} matching lines` : `no lines match ${JSON.stringify(query)}`} from line ${startLine}`;
          return {
            content: [{ type: "text", text: [`${heading}${nextLine ? ` (nextLine: ${nextLine})` : ""}`, ...rows].join("\n") }],
            details: { page, nextLine },
          };
        }
        let end = startLine - 1;
        let size = 0;
        while (end < lines.length && (size + lines[end].length + 1 <= pageSize || end === startLine - 1)) {
          size += lines[end++].length + 1;
        }
        const nextLine = end < lines.length ? end + 1 : null;
        const text = lines.slice(startLine - 1, end).join("\n").slice(0, pageSize);
        return {
          content: [{ type: "text", text: `${page}, lines ${startLine}–${end} of ${lines.length}${nextLine ? ` (nextLine: ${nextLine})` : ""}\n\n${text}` }],
          details: { page, nextLine },
        };
      } catch {
        return error(`${page} is unavailable in the installed Pi engine. Try index.md.`);
      }
    },
  });
}
