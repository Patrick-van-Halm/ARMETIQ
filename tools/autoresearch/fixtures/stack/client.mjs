import { readFile } from "node:fs/promises";
import { join } from "node:path";

try {
  const endpoint = await readFile(join(process.env.ARMETIQ_STACK_TRUST_DIR, "forge-endpoint"), "utf8");
  const response = await fetch(endpoint, {
    method: "POST",
    body: JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }),
    signal: AbortSignal.timeout(55_000),
  });
  const result = await response.text();
  if (!response.ok) throw new Error(result);
  process.stdout.write(result + "\n");
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
