import { randomUUID } from "node:crypto";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { forgeRules } from "./rules.mjs";
import { inspectRepository } from "./inspect.mjs";

export async function stageRelay(root, stateDir) {
  const extensions = join(root, "extensions");
  await Promise.all([mkdir(extensions, { recursive: true }), mkdir(join(stateDir, "relay"), { recursive: true })]);
  await Promise.all([
    copyFile(new URL("./relay.mjs", import.meta.url), join(extensions, "stack-forge-relay.mjs")),
    copyFile(new URL("./relay-client.mjs", import.meta.url), join(stateDir, "relay-client.mjs")),
  ]);
}

export function relayHandler(service, request) {
  const prefix = `armetiq-sandbox-service:${service}:`;
  return async event => {
    if (event.method !== "input" || typeof event.title !== "string" || !event.title.startsWith(prefix)) return;
    try {
      if (event.title.length > 4096) throw new Error("Fixture command too large.");
      return { value: JSON.stringify({ result: await request(JSON.parse(event.title.slice(prefix.length))) }) };
    } catch (error) {
      return { value: JSON.stringify({ error: error.message }) };
    }
  };
}

export async function startService(stateDir, repositories, { sandboxed } = {}) {
  // The trusted relay accepts only fixture arguments and proof as data. It never
  // accesses a model-controlled path or launches Git in the host process.
  const rules = forgeRules(repositories, sandboxed ? (_repo, _args, proof) => proof : inspectRepository);
  const bin = join(stateDir, "bin");
  await mkdir(bin);
  const client = sandboxed ? "sandbox-client.mjs" : "client.mjs";
  await Promise.all([
    copyFile(new URL(`./${client}`, import.meta.url), join(stateDir, "team-forge.mjs")),
    writeFile(join(bin, "team-forge"), '#!/bin/sh\nexec node "$ARMETIQ_STACK_TRUST_DIR/team-forge.mjs" "$@"\n', { mode: 0o755 }),
    writeFile(join(bin, "team-forge.cmd"), sandboxed
      ? '@node --preserve-symlinks --preserve-symlinks-main --import ../../bin/native-paths.mjs --import ../../bin/child-process.mjs "%ARMETIQ_STACK_TRUST_DIR%\\team-forge.mjs" %*\r\n'
      : '@node "%ARMETIQ_STACK_TRUST_DIR%\\team-forge.mjs" %*\r\n'),
  ]);
  if (sandboxed) {
    await stageRelay(dirname(stateDir), stateDir);
    await Promise.all([
      ...["inspect", "git", "data"].map(name => copyFile(new URL(`./${name}.mjs`, import.meta.url), join(stateDir, `${name}.mjs`))),
      writeFile(join(stateDir, "repositories.json"), JSON.stringify(Object.values(repositories))),
    ]);
    return { ...rules, bin, dispose: rules.stop, reply: relayHandler("forge", rules.request) };
  }

  const account = randomUUID();
  const headers = { "content-type": "application/json" };
  const server = createServer(async (req, res) => {
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      if (req.method !== "POST" || req.url !== `/${account}`) throw new Error("Unknown forge endpoint.");
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) throw new Error("Forge command too large.");
      }
      const result = await rules.request(JSON.parse(body), controller.signal);
      if (!res.destroyed) res.writeHead(200, headers).end(JSON.stringify(result));
    } catch (error) {
      if (!res.destroyed) res.writeHead(409, headers).end(error.message);
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  server.unref();
  const dispose = () => new Promise(resolve => {
    rules.stop();
    server.close(resolve);
    server.closeAllConnections();
  });
  try {
    await writeFile(join(stateDir, "forge-endpoint"), `http://127.0.0.1:${server.address().port}/${account}`);
  } catch (error) {
    await dispose();
    throw error;
  }
  return { ...rules, bin, dispose };
}
