import { open } from "node:fs/promises";
import { Type } from "typebox";
import { exposure } from "./tool-exposure.js";

const maxBytes = 64 * 1024;
const pageChars = 6_000;

export function indexSkill(source) {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const frontEnd = lines[0] === "---" ? lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(line)) : -1;
  const sections = [];
  let fence;
  for (let i = frontEnd + 1; i < lines.length; i++) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/.exec(lines[i]);
    if (heading) sections.push({ line: i + 1, depth: heading[1].length, title: heading[2].replace(/[ \t]+#+$/, "") });
    else if (i > frontEnd + 1 && /^ {0,3}(=+|-+)\s*$/.test(lines[i]) && /^ {0,3}[^`~\s]/.test(lines[i - 1]) && sections.at(-1)?.line !== i) {
      sections.push({ line: i, depth: lines[i].trim()[0] === "=" ? 1 : 2, title: lines[i - 1].trim() });
    }
  }
  if (lines.slice(frontEnd + 1, (sections[0]?.line ?? lines.length + 1) - 1).some((line) => line.trim())) {
    sections.unshift({ line: frontEnd + 2, depth: 1, title: "Introduction" });
  }
  return { lines, sections, metadata: frontEnd > 0 ? lines.slice(1, frontEnd).join("\n") : "" };
}

export function registerSkillReader(pi, getSkill) {
  pi.registerTool({
    name: "read_skill",
    exposure: exposure("read_skill"),
    label: "Read agent skill",
    description: "Read an enabled skill by name or stack ID. outline (default) lists frontmatter and heading lines; section reads one by its heading line; full reads everything. Continue with nextStartChar.",
    promptGuidelines: ["On first use of a matching skill, read_skill its outline, then the relevant sections including prerequisites and safety notes; read it full if unsure. Reuse unchanged guidance still in context. Read again only for missing or changed guidance. Batch independent skill reads in codemode."],
    parameters: Type.Object({
      id: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Integer({ minimum: 1 })]),
      action: Type.Optional(Type.Union([Type.Literal("outline"), Type.Literal("section"), Type.Literal("full")])),
      section: Type.Optional(Type.Integer({ minimum: 1, description: "Section heading line from the outline" })),
      startChar: Type.Optional(Type.Integer({ minimum: 0, maximum: maxBytes * 2 })),
    }),
    async execute(_id, { id, action = "outline", section, startChar = 0 }) {
      const fail = (text) => ({ content: [{ type: "text", text }], details: {}, isError: true });
      const skill = getSkill(id);
      if (!skill) return fail("That skill is not enabled in this session.");
      const path = skill.filePath ?? skill.path;
      try {
        const file = await open(path, "r");
        let source;
        try {
          const size = await file.stat();
          if (!size.isFile() || size.size > maxBytes) return fail("Skill file exceeds the read limit or is not a file.");
          const buffer = Buffer.alloc(maxBytes + 1);
          const { bytesRead } = await file.read(buffer);
          if (bytesRead > maxBytes) return fail("Skill file exceeds the read limit.");
          source = buffer.toString("utf8", 0, bytesRead);
        } finally {
          await file.close();
        }
        const { lines, sections, metadata } = indexSkill(source);
        let text = source;
        if (action === "outline") {
          const headings = sections.map(({ line, depth, title }) => `L${line} ${"  ".repeat(depth - 1)}${title}`);
          text = `${metadata ? `Frontmatter:\n${metadata}\n\n` : ""}Sections (pass heading line as section):\n${headings.join("\n") || "[No sections. Use action=full.]"}`;
        } else if (action === "section") {
          const index = sections.findIndex(({ line }) => line === section);
          if (index < 0) return fail("Unknown section heading line. Fetch the current outline.");
          text = lines.slice(section - 1, (sections[index + 1]?.line ?? lines.length + 1) - 1).join("\n");
        }
        if (startChar > text.length) return fail("Offset exceeds this skill view.");
        const end = Math.min(startChar + pageChars, text.length);
        const nextStartChar = end < text.length ? end : null;
        return {
          content: [{ type: "text", text: `${skill.name} — ${path}${nextStartChar === null ? "" : ` (nextStartChar: ${nextStartChar})`}\n\n${text.slice(startChar, end)}` }],
          details: { name: skill.name, path, nextStartChar },
        };
      } catch {
        return fail("Could not read the enabled skill.");
      }
    },
  });
}

export default function (pi) {
  let skills = [];
  pi.on("before_agent_start", ({ systemPromptOptions }) => {
    skills = systemPromptOptions.skills.filter((skill) => !skill.disableModelInvocation);
  });
  registerSkillReader(pi, (id) => skills.find((skill) => skill.name === id));
}
