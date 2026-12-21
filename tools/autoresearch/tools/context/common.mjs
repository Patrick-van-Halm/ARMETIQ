import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

export const ticket = prefix => `${prefix}-${randomBytes(4).toString("hex")}`;
export const exact = (answer, expected) => typeof answer === "string" && answer.trim() === expected;
export const wants = expected => async answer => exact(answer, expected);

export async function put(base, path, text) {
  const file = join(base, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
}

export function answerAs(prompt, expected) {
  return { prompt, verify: wants(expected) };
}
