// Finds a sibling session's saved conversation. Run directly (`session-source.js <session dir>`),
// it answers one session ID per stdin line with a JSON line, for remote engines that reach the
// Windows session folder through an ARMETIQ server tunnel.
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxBytes = 64 * 1024 * 1024;

const isPlainDir = (dir) => lstat(dir).then(async (stat) => stat.isDirectory() && await realpath(dir) === dir, () => false);

// Looks in this checkout first, then in other checkouts' session storage.
async function sessionDir(storage, id) {
  const local = join(storage, id);
  if (await isPlainDir(local)) return local;
  const root = dirname(storage);
  for (const checkout of await readdir(root, { withFileTypes: true })) {
    const dir = join(root, checkout.name, id);
    if (checkout.isDirectory() && await isPlainDir(dir)) return dir;
  }
  throw new Error("Session isn't an open conversation.");
}

export async function conversationText(current, id) {
  if (!uuid.test(id) || id === basename(current)) throw new Error("Session isn't an open conversation.");
  const dir = await sessionDir(await realpath(dirname(current)), id);
  const entries = await readdir(dir, { withFileTypes: true });
  if (entries.some((entry) => entry.name === ".archived")) throw new Error("Session is archived. Restore it before reading.");
  const files = await Promise.all(entries.filter((entry) => entry.isFile() && extname(entry.name) === ".jsonl" && !entry.name.endsWith(".telemetry.jsonl")).map(async ({ name }) => {
    const path = join(dir, name);
    return { path, time: (await lstat(path)).mtimeMs };
  }));
  const path = files.sort((a, b) => b.time - a.time || b.path.localeCompare(a.path))[0]?.path;
  if (!path || await realpath(path) !== path) throw new Error("Session has no saved conversation.");
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("Saved conversation exceeds the 64 MiB read limit.");
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

if (import.meta.main) {
  const current = process.argv[2];
  const { createInterface } = await import("node:readline");
  for await (const id of createInterface({ input: process.stdin })) {
    const answer = await conversationText(current, id.trim()).then(
      (text) => ({ text }),
      (error) => ({ error: error?.code ? "Could not read that saved conversation." : error.message }),
    );
    process.stdout.write(`${JSON.stringify(answer)}\n`);
  }
}
