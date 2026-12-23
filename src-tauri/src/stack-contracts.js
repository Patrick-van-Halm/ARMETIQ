// Cross-repository contracts from a text scan: HTTP routes and calls, environment variables, and message topics.
// Matching is heuristic. Results say where they come from so the coordinator can verify them.
import { boundary, contractCode, withoutRustTests } from "./contract-syntax.js";
export { classifyContracts, contractError, contractReport } from "./contract-findings.js";
export { selectGraphProjects as selectContractProject } from "./graph-query.js";

export const contractLineLimit = 40;
export const contractTruncated = "[Output truncated]";
export const contractFileLimit = `--max-count=${contractLineLimit}`;
export const contractSourceLimit = 600_000;

export function contractScan(repo, text, truncated = false) {
  const sample = grepRows(text);
  return { repo, rows: extractContracts(repo, sample.files), truncated: truncated || sample.truncated, capped: sample.capped };
}

export function parseContractSource(repo, file, source) {
  return extractContracts(repo, new Map([[file.replaceAll("\\", "/"), source.split("\n").map((text, i) => ({ line: i + 1, text }))]]));
}

// Parses one project's `git grep -n` output; the scan wrapper additionally reports coverage.
export function parseContracts(repo, output) {
  return extractContracts(repo, grepRows(output).files);
}

function grepRows(output) {
  const files = new Map();
  let truncated = false;
  for (const entry of output.split("\n")) {
    if (entry === contractTruncated) truncated = true;
    const match = /^((?:[^:\n]|:(?!\d+:))+):(\d+):(.*)$/.exec(entry);
    if (!match) continue;
    const file = match[1].replaceAll("\\", "/");
    if (!relativeSource(file) || testFile.test(file)) continue;
    const rows = files.get(file) ?? [];
    if (!rows.length) files.set(file, rows);
    rows.push({ line: Number(match[2]), text: match[3] });
  }
  const capped = [...files.values()].filter((lines) => lines.length >= contractLineLimit).length;
  return { files, truncated, capped };
}

const relativeSource = (file) => !/^(?:\/|\w:)|(?:^|\/)\.\.(?:\/|$)/.test(file);

function extractContracts(repo, files) {
  const rows = [];
  for (const [file, entries] of files) {
    if (!relativeSource(file) || testFile.test(file)) continue;
    rows.push(...extractFile(repo, file, entries));
  }
  return rows;
}

function extractFile(repo, file, entries) {
  const sorted = entries.toSorted((a, b) => a.line - b.line);
  const source = sorted.map(({ text }) => text).join("\n");
  const lexical = contractCode(source);
  const code = file.endsWith(".rs") ? withoutRustTests(lexical) : lexical;
  const rows = [];
  let prefix;
  let offset = source.length + 1;
  let contiguous = offset;
  // Walk backwards to record how far each line has uninterrupted source context.
  const cuts = sorted.map(() => 0);
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (sorted[i + 1]?.line !== sorted[i].line + 1) contiguous = offset - 1;
    cuts[i] = contiguous;
    offset -= sorted[i].text.length + 1;
  }
  offset = 0;
  for (const [index, { line, text }] of sorted.entries()) {
    const start = offset;
    offset += text.length + 1;
    const visible = code.slice(start, start + text.length);
    const positions = [...visible.matchAll(httpStarts)].map((hit) => hit.index);
    for (const [position, column] of positions.entries()) {
      const from = start + column;
      const to = start + (positions[position + 1] ?? text.length);
      const fragment = source.slice(from, to);
      if (fragment.startsWith("fetch")) {
        rows.push(httpObservation({ repo, file, line, column: column + 1 }, "consumer", fetchCall(source, code, from, cuts[index])));
        continue;
      }
      const controller = controllerPrefix(fragment);
      if (controller !== undefined) {
        prefix = controller;
        continue;
      }
      const at = { repo, file, line, column: column + 1 };
      const route = httpProvider(fragment, file);
      if (route?.spring && prefix === undefined && route.method === "ANY") prefix = route.path;
      else if (route) rows.push(httpObservation(at, "provider", route, prefix));
      else {
        const call = httpConsumer(fragment);
        if (call) rows.push(httpObservation(at, "consumer", call));
        else if (clientStart.test(fragment)) rows.push(httpObservation(at, "consumer", {}));
      }
    }
    rows.push(...namedObservations({ repo, file, line }, text, visible));
  }
  return rows;
}

function httpObservation(at, role, call, prefix) {
  const path = prefix === undefined ? (role === "provider" && call.path === "" ? "/" : call.path) : join(prefix, call.path ?? "");
  const normalized = path === undefined ? null : normalizeRoute(path);
  return { ...at, kind: "http", role, method: call.method ?? "UNKNOWN", ...(call.methods?.length ? { methods: call.methods } : {}),
    ...normalized, ...(!normalized || call.uncertain ? { uncertain: call.uncertain ?? "Dynamic URL or unsupported route expression" } : {}) };
}

function controllerPrefix(text) {
  return /^@Controller\(\s*['"`]([^'"`]*)/.exec(text)?.[1] ?? /^APIRouter\([^)]*prefix\s*=\s*['"]([^'"]*)/.exec(text)?.[1] ??
    /^\[Route\(\s*"([^"]*)"/.exec(text)?.[1];
}

function fetchCall(source, code, start, end) {
  const open = code.indexOf("(", start);
  const close = boundary(code, open, end);
  const path = /^\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1(?=\s*[,)]|\s*$)/.exec(source.slice(open + 1, close < 0 ? end : close + 1));
  if (!path) return { uncertain: "Dynamic URL or incomplete call boundary" };
  if (close < 0) return { path: path[2], uncertain: "Incomplete fetch call boundary; method not established" };
  const afterUrl = open + 1 + path[0].length;
  const options = code.slice(afterUrl, close).trim();
  if (!options) return { method: "GET", path: path[2] };
  const object = code.indexOf("{", afterUrl);
  if (object < 0 || !/^,\s*\{/.test(options)) return { path: path[2], uncertain: "Dynamic fetch options; method not established" };
  const objectEnd = boundary(code, object);
  let methodName = "GET";
  for (let i = object + 1; i < objectEnd;) {
    const property = /^\s*(?:method|['"]method['"])\s*:\s*(['"])([A-Za-z]+)\1\s*(?=[,}])/.exec(source.slice(i, objectEnd + 1));
    const field = code.slice(i, objectEnd).trimStart();
    const dynamic = field.startsWith("...") || field.startsWith("[") || /^\s*(?:method\b|['"]method['"])/.test(source.slice(i, objectEnd));
    if (property) methodName = method(property[2]);
    else if (dynamic) methodName = "UNKNOWN";
    for (; i < objectEnd && code[i] !== ","; i++) {
      if ("({[".includes(code[i])) i = boundary(code, i);
    }
    i++;
  }
  return { method: methodName, path: path[2], ...(methodName === "UNKNOWN" ? { uncertain: "Dynamic fetch options; method not established" } : {}) };
}

const q = "['\"`]";
const clients = "axios|ky|got|http|https|client|api|apiClient|\\$http|this\\.http|httpClient|requests|httpx|session|superagent|request";
const clientStart = new RegExp(String.raw`^(?:(?:${clients})\.(?:get|post|put|patch|delete|head)\s*\(|http\.(?:Get|Post|Head|NewRequest)|(?:Get|Post|Put|Patch|Delete|GetFromJson|PostAsJson|PutAsJson|GetString)Async)`);

// Coarse POSIX ERE patterns for `git grep -E`; the JavaScript parsers below decide what each line means.
export const contractPatterns = [
  `\\.(get|post|put|patch|delete|all|route)[[:space:]]*\\([[:space:]]*${q}`,
  "(Get|Post|Put|Patch|Delete|Request)Mapping",
  "@(Get|Post|Put|Patch|Delete|All|Controller)\\(",
  "\\.(GET|POST|PUT|PATCH|DELETE|Any)\\([[:space:]]*\"/",
  "Handle(Func)?\\([[:space:]]*\"([A-Z]+ )?/",
  "#\\[(get|post|put|patch|delete)\\(\"",
  "\\[(Http(Get|Post|Put|Patch|Delete)|Route)\\(",
  "APIRouter\\(",
  "export[[:space:]]+(async[[:space:]]+)?(function|const)[[:space:]]+(GET|POST|PUT|PATCH|DELETE)",
  `(^|[^[:alnum:]_$.])(fetch|(${clients})\\.(get|post|put|patch|delete|head))[[:space:]]*\\(`,
  "(Get|Post|Put|Patch|Delete|GetFromJson|PostAsJson|PutAsJson|GetString)Async\\(",
  "http\\.(Get|Post|Head|NewRequest)",
  "process\\.env|import\\.meta\\.env|os\\.(Getenv|getenv|environ)|env::var|GetEnvironmentVariable|System\\.getenv|ENV\\[",
  "^[[:space:]]*(-[[:space:]]*)?(export[[:space:]]+)?[A-Z][A-Z0-9_]{2,}[[:space:]]*[=:]|^ENV[[:space:]]",
  `\\.(publish|subscribe|emit|produce|consume|on)\\([[:space:]]*${q}`,
  "^[[:space:]]*(/\\*|\\*/|<!--|-->|#\\[[[:space:]]*(cfg\\(test\\)|([[:alnum:]_]+::)*test)|mod[[:space:]]+tests[[:space:]]*\\{|method[[:space:]]*:)",
  "^[}][[:space:]]*$",
];

const testFile = /(^|\/)(__tests__|tests?|specs?|fixtures?|mocks?|e2e)\/|[._-](test|spec)\.[^/.]+$|_test\.(go|py)$/i;
const envFile = /(^|\/)(\.env[^/]*|[^/]*\.env|docker-compose[^/]*\.ya?ml|compose[^/]*\.ya?ml|Dockerfile[^/]*)$/i;
const servers = "app|router|server|routes?|r|e|g|mux|v\\d|\\w+Router|\\w+Routes";
const method = (value) => (value ? value.toUpperCase() : "ANY");
const httpStarts = new RegExp(String.raw`(?<![\w$.])(?:fetch\s*\(|(?:${clients}|${servers})\.(?:get|post|put|patch|delete|all|options|head|route|GET|POST|PUT|PATCH|DELETE|Any)\s*\(|http\.(?:Get|Post|Head|NewRequest\w*)\s*\(|(?:Get|Post|Put|Patch|Delete|GetFromJson|PostAsJson|PutAsJson|GetString)Async\s*\(|Handle(?:Func)?\s*\(|APIRouter\s*\(|export\s+(?:async\s+)?(?:function|const)\s+(?:GET|POST|PUT|PATCH|DELETE)\b)|@(?:\w+\.(?:get|post|put|patch|delete|api_route)|(?:Get|Post|Put|Patch|Delete|Request)Mapping|Get|Post|Put|Patch|Delete|All|Controller)\b|#\[(?:get|post|put|patch|delete)\(|\[(?:Route|HttpGet|HttpPost|HttpPut|HttpPatch|HttpDelete)\b`, "g");

// Use only the host and normalized path; never surface credentials, query, fragment or base expressions.
export function normalizeRoute(raw) {
  let path = raw.trim();
  const absolute = /^(https?:)?\/\/([^/?#]+)/i.exec(path);
  let origin;
  let external = false;
  if (absolute) {
    if (/[{}\\]/.test(absolute[2])) return null;
    let url;
    try { url = new URL(absolute[0], "https://localhost"); } catch { return null; }
    origin = url.host;
    const host = url.hostname;
    const local = /^(?:localhost|host\.docker\.internal|0\.0\.0\.0|\[::1\])$|^127\./.test(host);
    // Single-label addresses may be internal; a host name alone never proves a service identity.
    external = !local && /[.:]/.test(host);
    path = path.slice(absolute[0].length) || "/";
  }
  const base = /^(?:\$?\{[^}]*\})+/.exec(path)?.[0];
  path = path.slice(base?.length ?? 0).replace(/\$?\{[^}]*\}/g, "{}").split(/[?#]/)[0];
  if (absolute && !path) path = "/";
  if (!path.startsWith("/") || path.includes("\\")) return null;
  path = path.replace(/:[A-Za-z_]\w*|<[^>]+>|\[[^\]]+\]/g, "{}").replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  return { path, external, ...(origin ? { origin } : {}), ...(base ? { dynamicBase: true } : {}) };
}

const join = (prefix, path) => `/${prefix.replace(/^\/|\/$/g, "")}/${path.replace(/^\//, "")}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1");

function httpProvider(text, file) {
  let m;
  if ((m = new RegExp(`^(?:${servers})\\.(get|post|put|patch|delete|all|options|head)\\s*\\(\\s*(${q})([^'"\`]*)\\2\\s*,`).exec(text)) && m.index === 0) return { method: method(m[1] === "all" ? "" : m[1]), path: m[3] };
  if ((m = /@\w+\.(get|post|put|patch|delete|api_route)\(\s*['"]([^'"]*)['"]/.exec(text)) && m.index === 0) return { method: method(m[1] === "api_route" ? "" : m[1]), path: m[2] };
  if ((m = /^\w+\.route\(\s*['"]([^'"]+)['"](.*)$/.exec(text)) && m.index === 0) {
    const listed = /methods\s*=\s*\[([^\]]*)\]/.exec(m[2])?.[1]?.match(/\w+/g) ?? [...m[2].matchAll(/\b(get|post|put|patch|delete)\(/g)].map((x) => x[1]);
    return { method: listed.length === 1 ? method(listed[0]) : "ANY", path: m[1], methods: listed.map(method) };
  }
  if ((m = /@(Get|Post|Put|Patch|Delete|Request)Mapping\s*(?:\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]*)")?/.exec(text)) && m.index === 0) {
    return { method: m[1] === "Request" ? method(/RequestMethod\.(\w+)/.exec(text)?.[1]) : method(m[1]), path: m[2] ?? "", spring: m[1] === "Request" };
  }
  if ((m = /@(Get|Post|Put|Patch|Delete|All)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/.exec(text)) && m.index === 0) return { method: method(m[1] === "All" ? "" : m[1]), path: m[2] ?? "" };
  if ((m = /^\w+\.(GET|POST|PUT|PATCH|DELETE|Any)\(\s*"([^"]+)"/.exec(text)) && m.index === 0) return { method: method(m[1] === "Any" ? "" : m[1]), path: m[2] };
  if ((m = /Handle(?:Func)?\(\s*"(?:([A-Z]+)\s+)?(\/[^"]*)"/.exec(text)) && m.index === 0) return { method: method(m[1]), path: m[2] };
  if ((m = /#\[(get|post|put|patch|delete)\("([^"]+)"/.exec(text)) && m.index === 0) return { method: method(m[1]), path: m[2] };
  if ((m = /\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)")?/.exec(text)) && m.index === 0) return { method: method(m[1]), path: m[2] ?? "" };
  if ((m = /export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/.exec(text)) && m.index === 0) {
    // Next.js App Router: app/(group)/users/[id]/route.ts serves /users/{id}.
    const route = /(?:^|\/)app\/(.*?)\/?route\.[cm]?[jt]sx?$/.exec(file);
    if (route) return { method: m[1], path: `/${route[1].split("/").filter((part) => !/^\(.*\)$/.test(part)).join("/")}` };
  }
  return null;
}

function httpConsumer(text) {
  let m;
  if ((m = new RegExp(`(?:^|[^\\w$.])(?:${clients})\\.(get|post|put|patch|delete|head)\\s*\\(\\s*f?(${q})([^'"\`]+)\\2`).exec(text)) && m.index === 0) return { method: method(m[1]), path: m[3] };
  if ((m = /\b(Get|Post|Put|Patch|Delete|GetFromJson|PostAsJson|PutAsJson|GetString)Async\(\s*\$?"([^"]+)"/.exec(text)) && m.index === 0) {
    return { method: method(m[1].replace(/FromJson|AsJson|String/, "")), path: m[2] };
  }
  if ((m = /http\.(Get|Post|Head)\(\s*"([^"]+)"/.exec(text)) && m.index === 0) return { method: method(m[1]), path: m[2] };
  if ((m = /http\.NewRequest(?:WithContext)?\([^"]*"(GET|POST|PUT|PATCH|DELETE)"\s*,\s*"([^"]+)"/.exec(text)) && m.index === 0) return { method: m[1], path: m[2] };
  return null;
}

const envReads = [
  /process\.env\.([A-Z][A-Z0-9_]+)/g, /process\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]/g, /import\.meta\.env\.([A-Z][A-Z0-9_]+)/g,
  /os\.(?:Getenv|getenv)\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g, /os\.environ(?:\.get\(|\[)\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
  /env::var(?:_os)?\(\s*"([A-Z][A-Z0-9_]+)"/g, /GetEnvironmentVariable\(\s*"([A-Z][A-Z0-9_]+)"/g, /System\.getenv\(\s*"([A-Z][A-Z0-9_]+)"/g,
  /ENV\[['"]([A-Z][A-Z0-9_]+)['"]\]/g,
];

const topicPattern = /[\w$]+\.(publish|emit|produce|subscribe|consume|on)\s*\(\s*(['"\x60])([\p{L}\p{N}\p{M}_.:/-]{3,})\2/gu;
function namedObservations(at, text, code) {
  const rows = [];
  for (const pattern of envReads) {
    for (const hit of text.matchAll(pattern)) {
      if (code[hit.index] === text[hit.index]) rows.push({ ...at, column: hit.index + 1, kind: "env", role: "consumer", name: hit[1] });
    }
  }
  if (envFile.test(at.file)) {
    const name = /^\s*(?:-\s*)?(?:export\s+)?(?:ENV\s+)?([A-Z][A-Z0-9_]{2,})\s*[=:\s]/.exec(code)?.[1];
    if (name) rows.push({ ...at, column: text.indexOf(name) + 1, kind: "env", role: "provider", name });
  }
  for (const hit of text.matchAll(topicPattern)) {
    const [, action, , name] = hit;
    if (code[hit.index] !== text[hit.index]) continue;
    if (action === "on" && !/^(?:socket|io|channel|bus|emitter|ws|nc|consumer|subscriber|pubsub|redis)\w*\.on/i.test(hit[0])) continue;
    rows.push({ ...at, column: hit.index + 1, kind: "topic", role: ["publish", "emit", "produce"].includes(action) ? "provider" : "consumer", name });
  }
  return rows;
}
