import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { checks, consumers, producer, range, tag } from "./data.mjs";
import { bumpHead, git } from "./git.mjs";

export function inspectRepository(repo, [command, key]) {
  const name = basename(repo.path);
  if (name === producer && command === "release" && key === tag) return git(repo.path, "rev-parse", `${tag}^{commit}`);
  if (Object.hasOwn(consumers, name) && command === "open-pull" && key === consumers[name].branch) {
    return bumpHead(repo, key, producer, range);
  }
  if (name === "signal-control" && command === "approval" && key === "east") {
    return readFileSync(join(repo.path, "approvals/east.txt"), "utf8").trim();
  }
  if (name === "signal-gateway" && command === "check" && Object.hasOwn(checks, key)) {
    return JSON.parse(readFileSync(join(repo.path, checks[key].file), "utf8"));
  }
}
