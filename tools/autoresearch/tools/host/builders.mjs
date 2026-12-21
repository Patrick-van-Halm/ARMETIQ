import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const value = body => ({ value: JSON.stringify(body) });
export const cancelled = { cancelled: true };

export function request(event, prefix, method = "input") {
  return event.type === "extension_ui_request" && event.method === method && event.title?.startsWith(prefix)
    ? event.title.slice(prefix.length)
    : undefined;
}

export function answerContains(answer, phrase) {
  const clean = text => String(text ?? "").normalize("NFKC").toLowerCase().replace(/[*`]/g, "").replace(/\s+/gu, " ").trim();
  const term = clean(phrase);
  const text = clean(answer);
  return text.split(term).some((part, i, parts) => i < parts.length - 1 &&
    !/[\p{L}\p{N}]$/u.test(part) && !/^[\p{L}\p{N}]/u.test(parts[i + 1]));
}

export function fixture({ cwd }, spec, { reply, extraExtensions, env, done } = {}) {
  const expected = Array.isArray(spec.expected) ? spec.expected : [spec.expected];
  return {
    cwd,
    prompt: spec.prompt,
    tools: ["read", ...(spec.file ? ["write"] : []), "ask", "mcp__armetiq__*",
      "web_fetch", "web_search", "browser_use", "computer_use", "tool_search", "codemode"].join(","),
    ...(reply && { reply }),
    ...(env && { env }),
    ...(extraExtensions && { extraExtensions }),
    ...(spec.maxTargetCalls && { maxTargetCalls: spec.maxTargetCalls }),
    async verify(answer) {
      return expected.every(term => answerContains(answer, term)) &&
        !(spec.absent ?? []).some(term => answerContains(answer, term)) && (!done || await done());
    },
  };
}

export async function registerManagement({ root, extensionsDir }, models) {
  const file = join(root, "checkout-management.mjs");
  const source = pathToFileURL(join(extensionsDir, "armetiq-mcp.js")).href;
  await writeFile(file, `
import register from ${JSON.stringify(source)};
const modelRegistry = { getAvailable: () => ${JSON.stringify(models)}, getApiKeyAndHeaders: async () => ({ ok: false }) };
export default pi => register({
  registerTool(tool) {
    pi.registerTool({
      ...tool,
      execute: (id, args, signal, update, ctx) =>
        tool.execute(id, args, signal, update, { ui: ctx.ui, modelRegistry }),
    });
  },
});
`);
  return file;
}
