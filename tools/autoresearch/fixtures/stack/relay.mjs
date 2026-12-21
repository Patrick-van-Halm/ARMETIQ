import { readFileSync } from "node:fs";
import { lstat, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "typebox";

function checkoutSchema({ type, description }) {
  if (type === "array") return Type.Array(Type.String(), { description });
  if (type === "integer") return Type.Integer({ description });
  return Type.String({ description });
}

function registerCheckout(pi, stateDir) {
  let config;
  try {
    config = JSON.parse(readFileSync(join(stateDir, "checkout-schema.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (config.path !== process.cwd()) return;
  const { name, description, properties } = config;
  pi.registerTool({
    name, label: name, description,
    parameters: Type.Object(Object.fromEntries(Object.entries(properties).map(([key, schema]) => [key, checkoutSchema(schema)])), { additionalProperties: false }),
    async execute(_id, args, signal, _update, ctx) {
      const input = JSON.stringify({ cwd: process.cwd(), name, args });
      const raw = await ctx.ui.input(`armetiq-sandbox-service:checkout:${input}`, undefined, { signal });
      const { result, error } = JSON.parse(raw ?? '{"error":"Fixture service unavailable."}');
      return { content: [{ type: "text", text: error ?? JSON.stringify(result) }], isError: Boolean(error), details: {} };
    },
  });
}

export default function (pi) {
  const stateDir = process.env.ARMETIQ_STACK_TRUST_DIR;
  if (!stateDir) return;
  registerCheckout(pi, stateDir);
  const dir = join(stateDir, "relay");
  const claimed = new Set();
  const servicePattern = /^forge$/;
  const filePattern = /^[a-f0-9-]{36}\.request$/;
  let timer;

  async function respond(file, ctx) {
    const path = join(dir, file);
    const working = path + ".working";
    try {
      // Workers share the same directory. Rename makes a request single-consumer.
      await rename(path, working);
    } catch {
      return;
    }
    const response = path.replace(/\.request$/, ".response");
    const temporary = response + ".tmp";
    try {
      const entry = await lstat(working);
      if (!entry.isFile() || entry.size > 4096) throw new Error("Invalid fixture request.");
      const { service, input } = JSON.parse(await readFile(working, "utf8"));
      if (!servicePattern.test(service)) throw new Error("Unknown fixture service.");
      const answer = await ctx.ui.input(`armetiq-sandbox-service:${service}:${JSON.stringify(input)}`);
      await writeFile(temporary, answer ?? JSON.stringify({ error: "Fixture service unavailable." }), { flag: "wx" });
      await rename(temporary, response);
    } finally {
      await Promise.all([working, temporary].map(path => rm(path, { force: true })));
    }
  }

  pi.on("session_start", (_event, ctx) => {
    timer = setInterval(() => {
      readdir(dir).then(files => {
        for (const file of files) {
          if (!filePattern.test(file) || claimed.has(file) || claimed.size >= 8) continue;
          claimed.add(file);
          respond(file, ctx).catch(() => undefined).finally(() => claimed.delete(file));
        }
      }).catch(() => undefined);
    }, 75);
    timer.unref();
  });
  pi.on("session_shutdown", () => clearInterval(timer));
}
