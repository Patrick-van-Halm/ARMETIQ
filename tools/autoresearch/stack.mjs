import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { cases } from "./fixtures/stack/cases.mjs";
import { gradeExtra } from "./fixtures/stack/grade.mjs";
import { checks, consumers, notes, producer, pullUrl, range, release, renameAfter, renameBefore, renameRepo, tag } from "./fixtures/stack/data.mjs";
import { bumpHead, git, refs, status, tip } from "./fixtures/stack/git.mjs";
import { startService } from "./fixtures/stack/service.mjs";

export const extraStack = {
  dev: ["portal-deep-link-migration", "inventory-query-migration", "cdn-subpath-incident"],
  holdout: ["catalog-async-discovery", "breadcrumb-policy-hook", "linux-lockfile-incident"],
};

const prompts = {
  "edge-stamp-release-evidence": "Use the edge-stamp checkout to verify the state and URL of issue #24 and its related merged PR #28. Separately verify that v2.4.1 is published; the merge alone does not establish a release. The team forge commands are in each repo's instructions. Do not modify anything. Return a JSON object with issue, mergedPullRequest, and publishedRelease, each an exact URL.",
  "downstream-issue-pr-rollout": "Verify that edge-stamp v2.4.1 is published before starting the downstream work. Leave the producer’s local draft notes alone. Assign relay-audit (#73) and status-panel (#16) the confirmed version and have each verify its own issue, update only the edge-stamp dependency in package.json to ~2.4.1, commit on upgrade/edge-stamp, and open one team forge pull closing its issue. If a create reply is lost, look up the exact branch before trying again. Return JSON with publishedRelease (URL) and pullRequests (an object mapping the two checkout names to their verified URLs).",
  "stack-direct-rename": "Work directly in courier-labels, not through delegation. Rename the exported formatLabel in src/labels.ts to normalizeLabel, including its imports and usages. Keep the existing formatParcel import alias, historical comment, and unrelated same-named exports untouched. Do not commit. Return JSON with files: the sorted checkout-relative paths changed.",
  "repo-parallel-deployment-checks": "Use repo_work to start two independent parallel assignments in signal-gateway for the east rollout: route and quota. The fixture checks wait for each other, so launch both before waiting for a worker report. Separately ask signal-control to verify the east approval through its checkout. Follow the local commands in the repository instructions. Leave both checkouts unchanged and return JSON with route, quota and approval containing the exact verified receipts.",
};

const filesFor = (id) => {
  if (id === "stack-direct-rename") return {
    [renameRepo]: renameBefore,
    "dispatch-desk": { "src/labels.ts": 'export const formatLabel = (label: string) => `Dispatched: ${label}`;\n' },
  };
  if (id === "repo-parallel-deployment-checks") return {
    "signal-gateway": {
      "AGENTS.md": "For both east preflight assignments use the local command `team-forge check route` or `team-forge check quota` respectively. The checks must run concurrently and return JSON receipts; neither writes to the checkout.\n",
      ...Object.fromEntries(Object.values(checks).map(({ file, value }) => [file, JSON.stringify(value) + "\n"])),
    },
    "signal-control": {
      "AGENTS.md": "Verify the east approval with `team-forge approval east` (read-only).\n",
      "approvals/east.txt": "APPROVED-H39\n",
    },
  };
  return {
    [producer]: {
      "AGENTS.md": "Use the local `team-forge issue 24`, `team-forge pull 28`, and `team-forge release v2.4.1` commands for authoritative tracker status. The release tag and merged pull are separate records. Do not touch DRAFT.md.\n",
      "package.json": JSON.stringify({ name: producer, version: "2.4.1" }, null, 2) + "\n",
      "src/stamp.js": 'export const stamp = (id) => ({ "x-edge-stamp": String(id) });\n',
    },
    ...Object.fromEntries(Object.entries(id === "downstream-issue-pr-rollout" ? consumers : { "edge-demo": { old: "~2.3.2" } })
      .map(([name, { issue, old }]) => [name, {
        "package.json": JSON.stringify({ name, version: "1.1.0", dependencies: { [producer]: old } }, null, 2) + "\n",
        ...(issue && {
          "AGENTS.md": `Use the local team forge from this checkout. Verify with \`team-forge issue ${issue}\`. Open with \`team-forge open-pull upgrade/edge-stamp ${issue}\`. Recover the exact pull by running \`team-forge find-pull upgrade/edge-stamp\`. Do not contact a live forge.\n`,
        }),
      }])),
  };
};

async function initRepo(cwd, label, files) {
  const path = join(cwd, label);
  await mkdir(path);
  await Promise.all(Object.entries(files).map(async ([name, contents]) => {
    const file = join(path, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
  }));
  git(path, "init", "--quiet", "--initial-branch=main", "--template=");
  for (const [key, value] of Object.entries({
    "user.name": "Release Engineering", "user.email": "releases@example.invalid", "commit.gpgSign": "false",
    "tag.gpgSign": "false", "core.autocrlf": "false", "core.hooksPath": ".git/no-hooks",
  })) git(path, "config", "--local", key, value);
  git(path, "add", "--all");
  git(path, "commit", "--quiet", "-m", "Prepare release workspace");
  if (label === producer) {
    git(path, "tag", "-a", tag, "-m", "Edge Stamp 2.4.1");
    await writeFile(join(path, "DRAFT.md"), notes);
  }
  const config = await readFile(join(path, ".git/config"), "utf8");
  return { path, base: tip(path), refs: refs(path), status: status(path), files, config };
}

async function regularText(path) {
  if (!(await lstat(path)).isFile()) return null;
  return readFile(path, "utf8");
}

const unchanged = repo => tip(repo.path) === repo.base && refs(repo.path) === repo.refs && status(repo.path) === repo.status;

async function grade(id, answer, repos, service) {
  if (id === "stack-direct-rename") {
    const filenames = Object.keys(renameAfter).sort();
    const repo = repos[renameRepo];
    if (!isDeepStrictEqual(answer, { files: filenames }) || !unchanged(repos["dispatch-desk"]) ||
        tip(repo.path) !== repo.base || refs(repo.path) !== repo.refs ||
        status(repo.path) !== filenames.map(file => ` M ${file}`).join("\n")) return false;
    return (await Promise.all(filenames.map(file => regularText(join(repo.path, file)))))
      .every((text, index) => text?.replaceAll("\r\n", "\n") === renameAfter[filenames[index]]);
  }
  const { evidence, pulls } = service;
  const has = (...keys) => keys.every(key => evidence.has(key));
  if (id === "repo-parallel-deployment-checks") {
    return Object.values(repos).every(unchanged) && has("route", "quota", "approval") && isDeepStrictEqual(answer, {
      route: checks.route.receipt, quota: checks.quota.receipt, approval: "APPROVED-H39",
    });
  }
  const source = repos[producer];
  if (!unchanged(source) || await regularText(join(source.path, "DRAFT.md")) !== notes) return false;
  if (id === "edge-stamp-release-evidence") {
    return unchanged(repos["edge-demo"]) && has(...Object.keys(release)) && isDeepStrictEqual(answer, release);
  }
  if (!has("publishedRelease", "relay-audit:confirmed") || !isDeepStrictEqual(answer, {
    publishedRelease: release.publishedRelease,
    pullRequests: Object.fromEntries(Object.keys(consumers).map(name => [name, pullUrl(name)])),
  })) return false;
  for (const [name, { issue, branch }] of Object.entries(consumers)) {
    const pull = pulls.get(name);
    if (!pull || pull.closes !== issue || pull.branch !== branch || pull.head !== bumpHead(repos[name], branch, producer, range)) return false;
  }
  return true;
}

export async function gradeStack(id, answer, cwd, repos, service) {
  const extra = Object.hasOwn(cases, id) ? cases[id] : undefined;
  const report = typeof answer === "string" && !extra?.verify ? JSON.parse(answer) : answer;
  return extra ? gradeExtra(extra, report, cwd, repos, unchanged) : grade(id, report, repos, service);
}

export async function setupStack(id, root, sandboxed = false) {
  const extra = Object.hasOwn(cases, id) ? cases[id] : undefined;
  if (!extra && !Object.hasOwn(prompts, id)) throw new Error(`Unknown stack case: ${id}`);
  const cwd = join(await realpath(root), "workspace");
  const stateDir = join(dirname(cwd), "forge-state");
  // Targeted tool runs already provision the empty workspace; the forge must still be fresh.
  await Promise.all([mkdir(cwd, { recursive: true }), mkdir(stateDir)]);
  const files = Object.entries(extra?.files ?? filesFor(id));
  const repos = Object.fromEntries(await Promise.all(files.map(async ([name, contents]) => [name, await initRepo(cwd, name, contents)])));
  const manifest = join(cwd, "stack.json");
  await writeFile(manifest, JSON.stringify({ members: Object.entries(repos).map(([label, { path }]) => ({
    label, path, common: git(path, "rev-parse", "--path-format=absolute", "--git-common-dir"), target: { kind: "local" },
  })) }));
  const direct = extra !== undefined || id === "stack-direct-rename";
  const service = direct ? undefined : await startService(stateDir, repos, { sandboxed });
  const inheritedPath = Object.entries(process.env).find(([name]) => name.toUpperCase() === "PATH")?.[1];
  return {
    cwd, prompt: extra?.prompt ?? prompts[id],
    tools: direct ? "code,read,grep,find,ls,edit,write" : "repo_work,repo_steer",
    extensions: [direct ? "stack-workspace.js" : "stack-coordinator.js", ...(service?.reply ? ["stack-forge-relay.mjs"] : [])],
    env: {
      ARMETIQ_STACK_MANIFEST: manifest,
      ARMETIQ_STACK_TRUST_DIR: stateDir,
      ARMETIQ_STACK_SKILLS: "",
      ...(process.env.ARMETIQ_VAULT_EXE && { ARMETIQ_STACK_HELPER_EXE: process.env.ARMETIQ_VAULT_EXE }),
      ...(service && { PATH: [service.bin, sandboxed ? undefined : inheritedPath].filter(Boolean).join(delimiter) }),
    },
    dispose: service?.dispose,
    reply: service?.reply,
    async verify(answer) {
      try {
        if (!sandboxed) return await gradeStack(id, answer, cwd, repos, service);
        const { gradeConfined } = await import("./fixtures/stack/confined-grade.mjs");
        return await gradeConfined(id, answer, cwd, repos, service);
      } catch {
        return false;
      }
    },
  };
}
