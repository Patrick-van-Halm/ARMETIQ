import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gradeStack } from "../../stack.mjs";

const { id, answer, repos, service } = JSON.parse(await readFile(process.argv[2], "utf8"));
let passed = true;
for (const repo of Object.values(repos)) {
  // Do not honor configuration supplied by a submission, even inside confinement.
  if (await readFile(join(repo.path, ".git", "config"), "utf8") !== repo.config) {
    passed = false;
    break;
  }
}
if (passed) {
  const state = service && { evidence: new Set(service.evidence), pulls: new Map(service.pulls) };
  passed = await gradeStack(id, answer, process.cwd(), repos, state);
}
process.stdout.write(String(passed));
