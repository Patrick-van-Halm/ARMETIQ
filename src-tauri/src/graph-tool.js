import { execFile } from "node:child_process";
import { Type } from "typebox";
import { exposure } from "./tool-exposure.js";
import { redactTranscriptText } from "./transcript-redaction.js";

const graphParameters = {
  section: Type.Optional(Type.Union([Type.Literal("connections"), Type.Literal("dependencies"), Type.Literal("contracts")], {
    description: "Use dependencies for exact lockfile versions; contracts for HTTP routes, calls, env vars and topics. Default: connections.",
  })),
  project: Type.Optional(Type.String({ maxLength: 256, description: "Filter the graph to this project name." })),
  query: Type.Optional(Type.String({ maxLength: 256, description: "Filter by package name, npm install alias, version, or graph text." })),
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 100_000, description: "Continue from Next offset." })),
};

function scan(command, args, request, signal, env) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      encoding: "utf8", windowsHide: true, signal, env, timeout: 60_000, maxBuffer: 16_384,
    }, (error, stdout) => {
      if (error) {
        reject(new Error(signal?.aborted ? "Code Graph scan canceled." : "Code Graph helper did not finish. Verify the workspace is available."));
        return;
      }
      try {
        const response = JSON.parse(stdout);
        if (typeof response.error === "string") reject(new Error(response.error));
        else if (typeof response.text === "string") resolve(response);
        else reject(new Error("Code Graph returned an invalid response."));
      } catch {
        reject(new Error("Code Graph returned an invalid response."));
      }
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(`${JSON.stringify(request)}\n`);
  });
}

function projectGraphAvailable() {
  const { ARMETIQ_GRAPH_HELPER, ARMETIQ_GRAPH_TUNNEL, ARMETIQ_SERVER_BRIDGE } = process.env;
  return Boolean(ARMETIQ_GRAPH_HELPER || (ARMETIQ_GRAPH_TUNNEL && ARMETIQ_SERVER_BRIDGE));
}

async function queryProjectGraph({ section, project, query, offset }, signal, ctx) {
  const helper = process.env.ARMETIQ_GRAPH_HELPER;
  const tunnel = process.env.ARMETIQ_GRAPH_TUNNEL;
  const bridge = process.env.ARMETIQ_SERVER_BRIDGE;
  const remote = tunnel && bridge;
  const options = { project, section: section === "dependencies" ? "dependencies" : "overview", query, offset };
  try {
    const response = remote
      ? await scan(process.execPath, [bridge, "graph", tunnel], options, signal, { ...process.env, BUN_BE_BUN: "1" })
      : await scan(helper, ["--armetiq-code-graph"], {
        ...options, cwd: ctx?.cwd ?? process.cwd(), stackManifest: process.env.ARMETIQ_STACK_MANIFEST,
        trustDir: process.env.ARMETIQ_GRAPH_TRUST_DIR,
      }, signal);
    const nextOffset = response.nextOffset;
    const paging = Number.isSafeInteger(nextOffset) ? `\nNext offset: ${nextOffset}` : "";
    return result(response.text + paging);
  } catch (error) {
    const text = error instanceof Error ? redactTranscriptText(error.message) : "Could not read the Code Graph.";
    return result(text, true);
  }
}

function result(text, isError = false) {
  return { content: [{ type: "text", text: redactTranscriptText(text) }], details: {}, isError };
}

function contractsPage({ text, isError }, query, offset = 0) {
  const match = !isError && query?.trim().toLowerCase();
  const lines = text.split("\n").filter((line) => !match || line.toLowerCase().includes(match));
  const page = [];
  let bytes = 0;
  let next = offset;
  for (; next < lines.length; next++) {
    const raw = lines[next];
    const line = raw.length > 1_000 ? `${raw.slice(0, 1_000)}…` : raw;
    const size = Buffer.byteLength(line) + 1;
    if (bytes + size > 5_000) break;
    bytes += size;
    page.push(line);
  }
  if (next < lines.length) page.push(`Next offset: ${next}`);
  return result(page.join("\n") || "No matching contracts on this page.", isError);
}

export function registerCodeGraph(pi, readContracts) {
  const native = projectGraphAvailable();
  const section = native ? graphParameters.section : Type.Optional(Type.Literal("contracts"));
  pi.registerTool({
    name: "code_graph",
    exposure: exposure("code_graph"),
    label: "Code Graph",
    description: native
      ? "Resolve direct dependencies and npm aliases to exact lockfile versions and release URLs, or inspect project connections and API contracts. Read-only."
      : "Find matching or missing HTTP routes and calls, destination hosts, env vars and message topics. Read-only.",
    parameters: Type.Object({ ...graphParameters, section }, { additionalProperties: false }),
    async execute(_id, input, signal, _update, ctx) {
      if (input.section === "contracts" || !native) {
        try {
          return contractsPage(await readContracts(signal, input.project), input.query, input.offset);
        } catch (error) {
          return result(error instanceof Error ? error.message : "Could not scan contracts.", true);
        }
      }
      return queryProjectGraph(input, signal, ctx);
    },
  });
}
