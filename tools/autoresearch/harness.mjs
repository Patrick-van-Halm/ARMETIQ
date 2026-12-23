import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { PiWorker } from "../../src-tauri/src/pi-rpc-worker.js";
import { jobsFor, rounds } from "./catalog.mjs";
import { setupExercise } from "./polyglot.mjs";
import { setupProject } from "./projects.mjs";
import { setupResearch } from "./research.mjs";
import { setupStack } from "./stack.mjs";
import { observe } from "./usage.mjs";
import { needsGraphHelper, setupTool } from "./tools/index.mjs";
import { drain, runtimeIdentity, sandboxLaunch, stageRelay, stageRuntime, validateTree } from "./sandbox-runtime.mjs";
import { graphToolNames } from "./graph-variants.mjs";
import { toolGrade } from "./tool-metrics.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const source = resolve(here, "../../src-tauri/src");
const extensionFile = name => name.endsWith(".js") || name === "speed-models.json" || name === "armetiq-tools.json";
const projectExtensions = ["ask-tool.js", "pi-knowledge.js", "token-tools.js", "skill-reading.js", "memory.js", "mcp-output.js", "tool-exposure.js"];

async function fingerprint(dir, names) {
  const hash = createHash("sha256");
  for (const name of names.sort()) {
    hash.update(name.replaceAll("\\", "/")).update("\0");
    hash.update(createHash("sha256").update(await readFile(join(dir, name))).digest());
  }
  return hash.digest("hex");
}

export async function plan(split, directory = source, model = "openai-codex/gpt-6.1-terra", pack = "all", execution = "external") {
  if (!["external", "sandboxed"].includes(execution)) throw new Error("Unknown execution mode.");
  if (!/^[^/\s]+\/\S+$/.test(model)) throw new Error("Expected provider/model.");
  const extensionsDir = resolve(directory);
  const evaluator = (await readdir(here)).filter(name => name.endsWith(".mjs"));
  for (const dir of ["fixtures", "tools"]) {
    const files = await readdir(join(here, dir), { recursive: true, withFileTypes: true });
    for (const file of files) if (file.isFile()) evaluator.push(relative(here, join(file.parentPath, file.name)));
  }
  evaluator.push("../../src-tauri/src/pi-rpc-worker.js", "../../src-tauri/src/name-session.js");
  const jobs = jobsFor(split, pack);
  const nativeGraph = jobs.some(job => needsGraphHelper(job.mode) || (execution === "sandboxed" &&
    (job.suite === "stack" || ["repo_work", "repo_steer", "checkout_mcp"].includes(job.target))));
  if (execution === "sandboxed") evaluator.push("../sandboxed/child-process.mjs", "../../src-tauri/src/provider-auth.js");
  const helper = process.env.ARMETIQ_VAULT_EXE;
  const graphHelperHash = nativeGraph && helper
    ? createHash("sha256").update(await readFile(helper)).digest("hex") : null;
  return {
    execution, ...(execution === "sandboxed" && { runtime: process.env.ARMETIQ_PI_NODE ? await runtimeIdentity() : null }),
    ...(nativeGraph && { graphHelperHash }),
    model, split, pack, datasetVersion: "8", extensionsDir,
    caseCount: jobs.length / rounds, rounds, attempts: jobs.length,
    extensionHash: await fingerprint(extensionsDir, (await readdir(extensionsDir)).filter(extensionFile)),
    datasetAndGraderHash: await fingerprint(here, evaluator), jobs,
  };
}

async function stageWorkers(dir, scratch) {
  await mkdir(scratch);
  await drain((await readdir(dir)).filter(extensionFile).map(name => name === "web-html.js"
    ? build({ entryPoints: [join(dir, name)], outfile: join(scratch, name), bundle: true, format: "esm", platform: "node" })
    : copyFile(join(dir, name), join(scratch, name))));
}

async function sessionDirectory(root) {
  // Session discovery scans sibling groups one level above the session collection.
  const session = join(root, "sessions", randomUUID());
  await mkdir(session, { recursive: true });
  return session;
}

async function stackTools(extensionsDir) {
  let marker;
  try {
    marker = await readFile(join(extensionsDir, "graph-variant.js"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return "repo_work,repo_steer,code_graph,codemode";
  }
  const variant = /^export default "(grouped|individual)";\n$/.exec(marker)?.[1];
  if (!variant) throw new Error("Invalid graph variant marker.");
  return ["repo_work", "repo_steer", ...graphToolNames(variant), "codemode"].join(",");
}

async function launchOptions(fixture, root, extensionsDir, executable, sandboxed) {
  const session = fixture.session ?? await sessionDirectory(root);
  const stack = Boolean(fixture.env?.ARMETIQ_STACK_MANIFEST);
  const env = sandboxed ? {} : Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|comspec|path|pathext|home|userprofile|appdata|localappdata|programdata|temp|tmp|tmpdir|lang|ARMETIQ_(PI_INSTALL|VAULT_EXE|CREDENTIAL_DIR|LSP_TOOLS_DIR))$/i.test(key)));
  if (fixture.env?.PATH) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
  }
  Object.assign(env, fixture.env, {
    PI_CODING_AGENT_DIR: join(root, "agent"), PI_CODING_AGENT_SESSION_DIR: session,
    ARMETIQ_SESSION_DIR: session, ARMETIQ_SPEED_FILE: join(session, "speed.json"),
    ARMETIQ_MEMORY_DIR: join(root, "memory"), ARMETIQ_BENCH_USAGE: "1", ARMETIQ_STACK_USAGE: "1",
  });
  await mkdir(env.PI_CODING_AGENT_DIR);
  if (stack) {
    env.ARMETIQ_STACK_PI = executable;
    env.ARMETIQ_STACK_WORKER_SCRATCH = join(root, "extensions");
    env.ARMETIQ_DEFERRED_TOOLS = "";
    if (!sandboxed) await stageWorkers(extensionsDir, env.ARMETIQ_STACK_WORKER_SCRATCH);
  }
  const extensions = new Set([...(fixture.extensions ?? projectExtensions), ...(fixture.extraExtensions ?? []),
    ...(sandboxed ? [join(root, "bin/relay.js"), join(root, "bin/provider.js")] : ["provider-auth.js", "claude-agent.js"]),
    "name-session.js", join(here, "fixtures/catalog-observer.js")]);
  const args = ["--no-session", "--session-dir", session, "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates",
    ...(stack ? ["--no-builtin-tools", "--no-approve"] : ["-e", "builtin:tool-search"]),
    "--tools", fixture.tools ?? (stack ? await stackTools(extensionsDir) : "+codemode,+grep,+find,+ls"), "-e", "builtin:codemode",
    ...[...extensions].flatMap(name => ["-e", resolve(extensionsDir, name)]), ...(fixture.extraArgs ?? [])];
  return { args, env };
}

export async function prompt(fixture, root, { model, extensionsDir, sandboxed, beforePrompt }, executable) {
  const options = await launchOptions(fixture, root, extensionsDir, executable, sandboxed);
  const launch = sandboxed ? await sandboxLaunch({ ...options, root, executable }) : { ...options, executable };
  const { ARMETIQ_GRAPH_HELPER, ARMETIQ_GRAPH_TUNNEL, ARMETIQ_SERVER_BRIDGE } = launch.env;
  const telemetry = observe({
    target: fixture.target, expectedActions: fixture.expectedActions,
    nativeGraph: Boolean(ARMETIQ_GRAPH_HELPER || (ARMETIQ_GRAPH_TUNNEL && ARMETIQ_SERVER_BRIDGE)),
    titleExpected: launch.env.ARMETIQ_SUBAGENT_ROLE !== "worker",
  });
  let failure;
  let verdict;
  const worker = new PiWorker({ ...launch, cwd: fixture.cwd, onRecord(event) {
    try {
      telemetry.record(event);
      fixture.onRecord?.(event);
      if (event.type === "tool_execution_end" && event.toolName === "armetiq_loop_verdict" && !event.isError) {
        verdict = event.result?.details?.done;
      }
      if (event.type === "extension_ui_request" && ["input", "confirm", "select", "editor"].includes(event.method)) {
        const reply = fixture.reply?.(event);
        Promise.resolve(reply).then(value => {
          worker.send({ type: "extension_ui_response", id: event.id, ...value ?? { cancelled: true, confirmed: false } });
        }).catch(error => {
          failure = error;
          worker.close("Fixture input failed.");
        });
      }
    } catch (error) {
      failure = error;
      worker.close(error.message);
    }
  } });
  const deadline = () => setTimeout(() => worker.close("Benchmark timed out."), 180_000);
  let timeout = deadline();
  let result;
  let exitCode;
  try {
    const provider = model.slice(0, model.indexOf("/"));
    const modelId = model.slice(provider.length + 1);
    const selected = await worker.request({ type: "set_model", provider, modelId });
    if (selected?.provider !== provider || selected.id !== modelId) throw new Error("Unexpected model.");
    const { levels } = await worker.request({ type: "get_available_thinking_levels" });
    await worker.request({ type: "set_thinking_level", level: levels.includes("low") ? "low" : "off" });
    await worker.request({ type: "set_auto_retry", enabled: false });
    if (beforePrompt) {
      clearTimeout(timeout);
      await beforePrompt();
      if (failure || worker.error) throw failure ?? worker.error;
      timeout = deadline();
    }
    const start = performance.now();
    const answer = await worker.prompt(fixture.prompt).catch(error => {
      // A verdict terminates the settled turn without an assistant text message.
      if (typeof verdict === "boolean" && error.message === "The Pi worker finished without a usable answer.") return "";
      throw failure ?? error;
    });
    const promptMs = performance.now() - start;
    const until = performance.now() + 5000;
    while (telemetry.titlePending() && performance.now() < until) await delay(25);
    if (failure) throw failure;
    result = { answer, promptMs, ...telemetry.finish() };
  } finally {
    clearTimeout(timeout);
    worker.close();
    if (sandboxed) exitCode = await worker.closed;
  }
  if (sandboxed && exitCode !== 0) throw new Error(`Sandboxed worker did not exit cleanly (${exitCode ?? "terminated"}).`);
  return result;
}

function reconcile(stats, metrics) {
  const all = [metrics.usage, metrics.titleUsage, ...metrics.workerUsage, ...metrics.stackUsage].filter(Boolean);
  const fields = ["input", "output", "cacheRead", "cacheWrite"];
  if (!stats.completed || stats.completed !== stats.requests || stats.rejected || stats.reservedUsd || stats.uncertainUsd || Math.abs(stats.costUsd - metrics.costUsd) > 1e-10
      || fields.some(key => stats[key] !== all.reduce((n, usage) => n + usage[key], 0))) {
    throw new Error("Worker usage did not match trusted inference receipts.");
  }
}

// Give each checkout its own parent, including retries. Never put the tool, phase or split in its path.
export function checkoutRoot() {
  return mkdtemp(join(tmpdir(), "worktree-"));
}

export async function attempt(job, batch, executable, exercises, bridge) {
  const sandboxed = batch.execution === "sandboxed";
  if (!["external", "sandboxed"].includes(batch.execution)) throw new Error("Explicit execution mode required.");
  const acquire = typeof bridge === "function" ? bridge : undefined;
  if (sandboxed !== Boolean(bridge)) throw new Error("Sandboxed attempts require an isolated inference bridge.");
  const started = performance.now();
  const timing = {};
  if (acquire) bridge = undefined;
  async function beforePrompt() {
    const ready = performance.now();
    timing.setupMs = ready - started;
    if (acquire) {
      bridge = await acquire();
      if (!bridge) throw new Error("Sandboxed attempt cancelled before prompt.");
    }
    timing.admissionMs = performance.now() - ready;
  }
  const root = await checkoutRoot();
  let fixture;
  try {
    const extensionsDir = sandboxed ? join(root, "extensions") : batch.extensionsDir;
    if (sandboxed) {
      [executable] = await drain([stageRuntime(root, job, "inference.js"), stageWorkers(batch.extensionsDir, extensionsDir)]);
      await stageRelay(root);
    }
    if (job.suite === "tools") fixture = await setupTool(job, root, extensionsDir, executable, await sessionDirectory(root), sandboxed);
    else if (job.suite === "projects") fixture = await setupProject(job.case, root, sandboxed);
    else if (job.suite === "stack") fixture = await setupStack(job.case, root, sandboxed);
    else if (job.suite === "polyglot") fixture = await setupExercise(exercises.get(job.case), root, sandboxed);
    else fixture = await setupResearch(job, root, sandboxed);
    if (sandboxed) {
      const reply = fixture.reply;
      fixture.reply = event => bridge ? bridge.reply(event) ?? reply?.(event) : { cancelled: true };
    }
    const { answer, ...metrics } = await prompt(fixture, root, { ...batch, extensionsDir, sandboxed, beforePrompt }, executable);
    if (sandboxed) {
      bridge.close();
      await validateTree(root);
      reconcile(bridge.stats(), metrics);
    }
    const correct = await fixture.verify(answer, metrics);
    const row = { ...job, ...metrics, execution: batch.execution, promptStarted: true, correct };
    timing.promptMs = metrics.promptMs;
    return { ...row, timing, passed: toolGrade(job, row) };
  } finally {
    try {
      bridge?.close();
      await fixture?.dispose?.();
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 10 });
      if (timing.promptMs !== undefined) {
        timing.finishMs = performance.now() - started - timing.setupMs - timing.admissionMs - timing.promptMs;
      }
    }
  }
}
