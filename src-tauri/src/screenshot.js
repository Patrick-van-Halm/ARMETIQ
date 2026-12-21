import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");

export async function saveScreenshot(data, directory, signal, maxLength) {
  if (typeof data !== "string" || data.length > maxLength || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw new Error("ARMETIQ returned an invalid or oversized screenshot.");
  }
  const png = Buffer.from(data, "base64");
  if (!png.subarray(0, pngSignature.length).equals(pngSignature)) throw new Error("ARMETIQ returned an invalid PNG.");
  const file = join(directory, `${randomUUID()}.png`);
  signal?.throwIfAborted();
  await writeFile(file, png, { flag: "wx", mode: 0o600, signal });
  return file;
}
