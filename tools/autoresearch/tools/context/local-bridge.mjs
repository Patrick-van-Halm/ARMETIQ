import { copyFile, realpath, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { registerProcessStatus } from "../../../../src-tauri/src/process-status.js";
import { registerWaitFor } from "../../../../src-tauri/src/wait-for.js";
import { localPrefix } from "./local-adapter.mjs";

async function stageAdapter(root, extensionsDir) {
  const dir = await realpath(extensionsDir);
  const rel = relative(await realpath(root), dir);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("Local fixtures require extensions staged inside their trial root.");
  }
  await copyFile(new URL("./local-adapter.mjs", import.meta.url), join(dir, "local-adapter.mjs"));
  for (const [module, registration] of [["wait-for", "registerWaitFor"], ["process-status", "registerProcessStatus"]]) {
    const path = join(dir, `${module}.js`);
    await rename(path, join(dir, `local-production-${module}.js`));
    const shim = [
      `import { ${registration} as production } from "./local-production-${module}.js";`,
      'import { registerLocal } from "./local-adapter.mjs";',
      `export const ${registration} = pi => registerLocal(pi, production);`,
      "",
    ].join("\n");
    await writeFile(path, shim, { flag: "wx" });
  }
}

function executor(readiness) {
  let execute;
  const api = { registerTool: tool => { execute = tool.execute; } };
  if (readiness) {
    registerWaitFor(api);
  } else {
    // Registration is synchronous. Do not register this evaluator as an ARMETIQ
    // session owner or let fixture lookups read the evaluator's ownership store.
    const dir = process.env.ARMETIQ_PROCESS_OWNERS_DIR;
    delete process.env.ARMETIQ_PROCESS_OWNERS_DIR;
    try {
      registerProcessStatus(api);
    } finally {
      if (dir !== undefined) process.env.ARMETIQ_PROCESS_OWNERS_DIR = dir;
    }
  }
  return execute;
}

const value = body => ({ value: JSON.stringify(body) });
const denied = () => value({ error: "Only the exact local fixture lookup is available." });

export async function localBridge({ root, extensionsDir }, target, resource) {
  await stageAdapter(root, extensionsDir);
  const readiness = Object.hasOwn(target, "mode");
  const name = readiness ? "wait_for" : "process_status";
  const execute = executor(readiness);
  const lifetime = new AbortController();
  let pending;

  return {
    async reply(event) {
      if (event.type !== "extension_ui_request" || event.method !== "input" ||
          typeof event.title !== "string" || !event.title.startsWith(localPrefix)) return;
      if (lifetime.signal.aborted || pending || event.title.length > 512) return denied();
      let input;
      try {
        input = JSON.parse(event.title.slice(localPrefix.length));
      } catch {
        return denied();
      }
      if (!input || input.tool !== name || !input.args || typeof input.args !== "object" || Array.isArray(input.args)) return denied();
      const args = readiness ? { timeoutMs: 10_000, ...input.args } : input.args;
      if (!isDeepStrictEqual(args, target) || resource.alive?.() === false) return denied();

      try {
        pending = execute("fixture", target, lifetime.signal);
        const result = await pending;
        if (lifetime.signal.aborted || resource.alive?.() === false ||
            (result.details.state === "running" && resource.gone) ||
            (result.details.state === "listening" && result.details.pid !== process.pid)) return denied();
        return value({ result });
      } catch {
        return value({ error: "Local fixture lookup failed." });
      } finally {
        pending = undefined;
      }
    },
    async dispose() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      try {
        await pending?.catch(() => {});
      } finally {
        await resource.dispose();
      }
    },
  };
}
