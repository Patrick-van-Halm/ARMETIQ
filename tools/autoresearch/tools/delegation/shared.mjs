import { randomBytes } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

export const receipt = () => `handoff-${randomBytes(8).toString("hex")}`;
export const json = fields => `Return only JSON with keys ${fields.join(", ")}.`;

export function verify(expected, sideEffect = () => true) {
  return async answer => {
    try {
      const report = typeof answer === "string" ? JSON.parse(answer) : answer;
      return isDeepStrictEqual(report, expected) && await sideEffect();
    } catch {
      return false;
    }
  };
}

export async function exactFile(path, value) {
  return (await lstat(path)).isFile() && (await readFile(path, "utf8")).replaceAll("\r\n", "\n") === value;
}

export function question(event) {
  const prefix = "armetiq-subagent-question:";
  if (event.type !== "extension_ui_request" || event.method !== "input" || !event.title?.startsWith(prefix)) return;
  try {
    return JSON.parse(event.title.slice(prefix.length));
  } catch {
    return undefined;
  }
}
