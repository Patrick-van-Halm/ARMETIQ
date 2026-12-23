import { execFile } from "node:child_process";
import { Type } from "typebox";
import { exposure, projectGraphAvailable } from "./tool-exposure.js";
import { redactTranscriptText } from "./transcript-redaction.js";
import { graphGitEnv } from "./graph-git-env.js";
import { graphPage, graphRequest, graphSections, scanProjects } from "./graph-query.js";

const enumField = (values, description) => Type.Optional(Type.Union(values.map(value => Type.Literal(value)), { description }));
const filePath = Type.String({ minLength: 1, maxLength: 1024, description: "Exact project-relative file path." });
const endpoint = Type.Object({ path: filePath, symbol: Type.String({ minLength: 1, maxLength: 256 }) }, { additionalProperties: false });
const sourceParameters = {
  byTarget: Type.Optional(Type.Boolean({ description: "imports only: inventory resolved local loads and includes across languages, sorted by target file with source locations. Unresolved references follow." })),
  path: Type.Optional(filePath),
  direction: enumField(["in", "out", "both"], "With path: in for importers, out for dependencies. Default both for imports, in for impact."),
  depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 12, description: "Impact/changes 1–5 (default 2); trace 1–12 (default 6)." })),
  filesOnly: Type.Optional(Type.Boolean({ description: "changes only: list staged and unstaged files, including eligible untracked source, without scanning symbols or impact. Omit depth." })),
  scope: enumField(["staged", "unstaged", "both"], "Git changes only (default both)."),
  server: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: "Trace only: backend ID from code action=servers. Defaults to automatic selection." })),
  callsOnly: Type.Optional(Type.Boolean({ description: "trace only: show the ordered symbols and call sites (file:line), including Tauri registration. Omit declaration coordinates." })),
  from: Type.Optional(endpoint),
  to: Type.Optional(endpoint),
};
const graphParameters = {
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
      }, signal, graphGitEnv());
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

async function sourceGraph(cwd, input, signal, navigator) {
  switch (input.section) {
    case "imports":
    case "impact": return (await import("./graph-imports.js")).fileGraph(cwd, input, signal);
    case "changes": return (await import("./graph-changes.js")).changedGraph(cwd, input, signal, navigator);
    case "trace": return (await import("./graph-trace.js")).traceGraph(cwd, input, signal, navigator);
    default: throw new Error("Unsupported graph section.");
  }
}

export function registerCodeGraph(pi, readContracts, options = {}) {
  const native = projectGraphAvailable();
  const section = native ? enumField(graphSections, "Default connections. imports lists direct local file loads across languages (code, stylesheets, scripts, resources, quoted includes). Omit path to scan all; runtime search paths are not inferred. impact requires path. changes uses scope and optional query, not path. trace needs from and to objects. Select project by ID in stacks.") : Type.Optional(Type.Literal("contracts"));
  pi.registerTool({
    name: "code_graph",
    exposure: exposure("code_graph"),
    label: "Code Graph",
    description: native
      ? "For staged or unstaged changes, section=changes compares changed files, symbols, contracts and affected tests by Git snapshot. Use git for raw patches. Also read project connections, direct dependencies (npm aliases, lockfile versions and release URLs), contracts, imports, transitive impact or symbol-to-symbol trace. Use code for individual references and edits."
      : 'section:"contracts" finds missing HTTP routes, calls, hosts, env vars and message topics. Read-only.',
    parameters: Type.Object({ ...graphParameters, section, ...(native ? sourceParameters : {}) }, { additionalProperties: false }),
    async execute(_id, input, signal, _update, ctx) {
      try {
        signal?.throwIfAborted();
        const request = graphRequest(input, native);
        if (request.section === "connections" || request.section === "dependencies") {
          return await queryProjectGraph(request, signal, ctx);
        }
        const timeout = AbortSignal.timeout(options.repos ? 120_000 : 60_000);
        const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
        const navigator = options.navigator && { ...options.navigator, approve: options.serverApproval?.(ctx) };
        const report = request.section === "contracts"
          ? await readContracts(active, request.project)
          : await scanProjects(request, active, { cwd: ctx?.cwd ?? process.cwd(), ...options, navigator }, sourceGraph);
        active.throwIfAborted();
        return result(graphPage(report, request), !!report.isError);
      } catch (error) {
        if (signal?.aborted) return result("Code Graph scan canceled.", true);
        return result(error instanceof Error ? error.message : "Could not scan graph.", true);
      }
    },
  });
}
