import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { inspectRepository } from "./inspect.mjs";
import { relay } from "./relay-client.mjs";

try {
  const cwd = process.cwd();
  const args = process.argv.slice(2);
  const repos = JSON.parse(await readFile(join(process.env.ARMETIQ_STACK_TRUST_DIR, "repositories.json"), "utf8"));
  const repo = repos.find(repo => repo.path === cwd);
  if (!repo) throw new Error("Run team-forge from the assigned repository root.");
  const result = await relay("forge", { cwd, args, proof: inspectRepository(repo, args) });
  process.stdout.write(JSON.stringify(result) + "\n");
} catch (error) {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
}
