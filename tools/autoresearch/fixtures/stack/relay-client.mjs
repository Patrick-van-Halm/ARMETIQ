import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export async function relay(service, input) {
  const dir = join(process.env.ARMETIQ_STACK_TRUST_DIR, "relay");
  const stem = join(dir, randomUUID());
  const request = stem + ".request";
  const response = stem + ".response";
  const temporary = stem + ".tmp";
  try {
    await writeFile(temporary, JSON.stringify({ service, input }), { flag: "wx" });
    await rename(temporary, request);
    const deadline = Date.now() + 55_000;
    while (Date.now() < deadline) {
      try {
        const { result, error } = JSON.parse(await readFile(response, "utf8"));
        if (error) throw new Error(error);
        return result;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await sleep(50);
    }
    throw new Error("Timed out waiting for the fixture service.");
  } finally {
    await Promise.all([request, response, temporary].map(file => rm(file, { force: true })));
  }
}
