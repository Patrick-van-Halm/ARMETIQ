// Cross-repository contracts from a text scan: HTTP routes and calls, environment variables, and message topics.
// Matching is heuristic. Results say where they come from so the coordinator can verify them.

const q = "['\"`]";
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
  `fetch\\([[:space:]]*${q}`,
  "(Get|Post|Put|Patch|Delete|GetFromJson|PostAsJson|PutAsJson|GetString)Async\\(",
  "http\\.(Get|Post|Head|NewRequest)",
  "process\\.env|import\\.meta\\.env|os\\.(Getenv|getenv|environ)|env::var|GetEnvironmentVariable|System\\.getenv|ENV\\[",
  "^[[:space:]]*(-[[:space:]]*)?(export[[:space:]]+)?[A-Z][A-Z0-9_]{2,}[[:space:]]*[=:]|^ENV[[:space:]]",
  `\\.(publish|subscribe|emit|produce|consume|on)\\([[:space:]]*${q}`,
];

const testFile = /(^|\/)(__tests__|tests?|specs?|fixtures?|mocks?|e2e)\/|[._-](test|spec)\.[^/.]+$|_test\.(go|py)$/i;
const envFile = /(^|\/)(\.env[^/]*|[^/]*\.env|docker-compose[^/]*\.ya?ml|compose[^/]*\.ya?ml|Dockerfile[^/]*)$/i;
const clients = "axios|ky|got|http|https|client|api|apiClient|\\$http|this\\.http|httpClient|requests|httpx|session|superagent|request";
const servers = "app|router|server|routes?|r|e|g|mux|v\\d|\\w+Router|\\w+Routes";
const method = (value) => (value ? value.toUpperCase() : "ANY");

// Leading base-URL expressions and query strings are dropped; parameters become {}.
// `origin` keeps where a call is sent: its host, or a base-URL expression such as ${API_BASE}.
export function normalizeRoute(raw) {
  let path = String(raw).trim();
  const origin = /^https?:\/\/([^/]+)/i.exec(path);
  path = path.replace(/^https?:\/\/[^/]*/i, "");
  const base = /^(\$\{[^}]*\}|\{[^}]*\})+/.exec(path)?.[0];
  path = path.slice(base?.length ?? 0).split(/[?#]/)[0];
  if (!path.startsWith("/")) return null;
  path = path.replace(/\$\{[^}]*\}|\{[^}]*\}|:[A-Za-z_]\w*|<[^>]+>|\[[^\]]+\]/g, "{}").replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  const host = origin?.[1].replace(/:\d+$/, "").toLowerCase();
  // Single-label hosts are usually service names on a shared network, such as http://api:8080.
  const external = Boolean(host) && host.includes(".") && !/^(localhost|127\.|0\.0\.0\.0|host\.docker\.internal)/.test(host);
  const result = { path: path.toLowerCase(), external };
  const from = origin?.[1].toLowerCase() ?? base;
  return from ? { ...result, origin: from } : result;
}

const join = (prefix, path) => `/${prefix.replace(/^\/|\/$/g, "")}/${path.replace(/^\//, "")}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1");

function httpProvider(text, file) {
  let m;
  if ((m = new RegExp(`\\b(?:${servers})\\.(get|post|put|patch|delete|all|options|head)\\s*\\(\\s*(${q})([^'"\`]*)\\2\\s*,`).exec(text))) return { method: method(m[1] === "all" ? "" : m[1]), path: m[3] };
  if ((m = /@\w+\.(get|post|put|patch|delete|api_route)\(\s*['"]([^'"]*)['"]/.exec(text))) return { method: method(m[1] === "api_route" ? "" : m[1]), path: m[2] };
  if ((m = /\.route\(\s*['"]([^'"]+)['"](.*)$/.exec(text))) {
    const listed = /methods\s*=\s*\[([^\]]*)\]/.exec(m[2])?.[1]?.match(/\w+/g) ?? [...m[2].matchAll(/\b(get|post|put|patch|delete)\(/g)].map((x) => x[1]);
    return { method: listed.length === 1 ? method(listed[0]) : "ANY", path: m[1], methods: listed.map(method) };
  }
  if ((m = /@(Get|Post|Put|Patch|Delete|Request)Mapping\s*(?:\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]*)")?/.exec(text))) {
    return { method: m[1] === "Request" ? method(/RequestMethod\.(\w+)/.exec(text)?.[1]) : method(m[1]), path: m[2] ?? "", spring: m[1] === "Request" };
  }
  if ((m = /@(Get|Post|Put|Patch|Delete|All)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/.exec(text))) return { method: method(m[1] === "All" ? "" : m[1]), path: m[2] ?? "" };
  if ((m = /\.(GET|POST|PUT|PATCH|DELETE|Any)\(\s*"([^"]+)"/.exec(text))) return { method: method(m[1] === "Any" ? "" : m[1]), path: m[2] };
  if ((m = /Handle(?:Func)?\(\s*"(?:([A-Z]+)\s+)?(\/[^"]*)"/.exec(text))) return { method: method(m[1]), path: m[2] };
  if ((m = /#\[(get|post|put|patch|delete)\("([^"]+)"/.exec(text))) return { method: method(m[1]), path: m[2] };
  if ((m = /\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)")?/.exec(text))) return { method: method(m[1]), path: m[2] ?? "" };
  if ((m = /export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/.exec(text))) {
    // Next.js App Router: app/(group)/users/[id]/route.ts serves /users/{id}.
    const route = /(?:^|\/)app\/(.*?)\/?route\.[cm]?[jt]sx?$/.exec(file);
    if (route) return { method: m[1], path: `/${route[1].split("/").filter((part) => !/^\(.*\)$/.test(part)).join("/")}` };
  }
  return null;
}

function httpConsumer(text) {
  let m;
  if ((m = new RegExp(`\\bfetch\\(\\s*(${q})([^'"\`]+)\\1`).exec(text))) return { method: method(/method:\s*['"](\w+)/.exec(text)?.[1] ?? "GET"), path: m[2] };
  if ((m = new RegExp(`(?:^|[^\\w$.])(?:${clients})\\.(get|post|put|patch|delete|head)\\s*\\(\\s*f?(${q})([^'"\`]+)\\2`).exec(text))) return { method: method(m[1]), path: m[3] };
  if ((m = /\b(Get|Post|Put|Patch|Delete|GetFromJson|PostAsJson|PutAsJson|GetString)Async\(\s*\$?"([^"]+)"/.exec(text))) {
    return { method: method(m[1].replace(/FromJson|AsJson|String/, "")), path: m[2] };
  }
  if ((m = /http\.(Get|Post|Head)\(\s*"([^"]+)"/.exec(text))) return { method: method(m[1]), path: m[2] };
  if ((m = /http\.NewRequest(?:WithContext)?\([^"]*"(GET|POST|PUT|PATCH|DELETE)"\s*,\s*"([^"]+)"/.exec(text))) return { method: m[1], path: m[2] };
  return null;
}

const envReads = [
  /process\.env\.([A-Z][A-Z0-9_]+)/g, /process\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]/g, /import\.meta\.env\.([A-Z][A-Z0-9_]+)/g,
  /os\.(?:Getenv|getenv)\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g, /os\.environ(?:\.get\(|\[)\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
  /env::var(?:_os)?\(\s*"([A-Z][A-Z0-9_]+)"/g, /GetEnvironmentVariable\(\s*"([A-Z][A-Z0-9_]+)"/g, /System\.getenv\(\s*"([A-Z][A-Z0-9_]+)"/g,
  /ENV\[['"]([A-Z][A-Z0-9_]+)['"]\]/g,
];

function parseLine(repo, file, line, text) {
  const rows = [];
  const at = { repo, file, line };
  const route = httpProvider(text, file);
  if (route) rows.push({ ...at, kind: "http", role: "provider", ...route });
  else {
    const call = httpConsumer(text);
    if (call) rows.push({ ...at, kind: "http", role: "consumer", ...call });
  }
  for (const pattern of envReads) for (const [, name] of text.matchAll(pattern)) rows.push({ ...at, kind: "env", role: "consumer", name });
  if (envFile.test(file)) {
    const name = /^\s*(?:-\s*)?(?:export\s+)?(?:ENV\s+)?([A-Z][A-Z0-9_]{2,})\s*[=:\s]/.exec(text)?.[1];
    if (name) rows.push({ ...at, kind: "env", role: "provider", name });
  }
  const topic = new RegExp(`\\.(publish|emit|produce|subscribe|consume|on)\\(\\s*(${q})([\\w.:/-]{3,})\\2`).exec(text);
  if (topic && (topic[1] !== "on" || /(socket|io|channel|bus|emitter|ws|nc|consumer|subscriber|pubsub|redis)\w*\.on\(/i.test(text))) {
    rows.push({ ...at, kind: "topic", role: ["publish", "emit", "produce"].includes(topic[1]) ? "provider" : "consumer", name: topic[3] });
  }
  return rows;
}

// Parses `git grep -n` output for one repository.
export function parseContracts(repo, output) {
  const rows = [];
  const prefixes = new Map();
  for (const entry of output.split("\n")) {
    const m = /^(.+?):(\d+):(.*)$/.exec(entry);
    if (!m || m[3].length > 500 || testFile.test(m[1])) continue;
    const [, file, line, text] = m;
    if (/^\s*(\/\/|\*|\/\*|# |<!--)/.test(text)) continue;
    // Controller-level prefixes apply to routes later in the same file.
    const prefix = /@Controller\(\s*['"`]([^'"`]*)/.exec(text)?.[1] ?? /APIRouter\([^)]*prefix\s*=\s*['"]([^'"]*)/.exec(text)?.[1] ??
      /^\s*\[Route\(\s*"([^"]*)"/.exec(text)?.[1];
    if (prefix !== undefined) {
      prefixes.set(file, prefix);
      continue;
    }
    for (const row of parseLine(repo, file, Number(line), text)) {
      if (row.spring && !prefixes.has(file) && row.method === "ANY") {
        prefixes.set(file, row.path);
        continue;
      }
      if (row.kind === "http") {
        const normalized = normalizeRoute(row.role === "provider" && prefixes.has(file) ? join(prefixes.get(file), row.path) : row.path);
        if (!normalized) continue;
        Object.assign(row, normalized);
      }
      rows.push(row);
    }
  }
  return rows;
}

const segments = (path) => path.split("/").filter(Boolean);
function routeMatch(provider, consumer) {
  const want = segments(consumer.path);
  const have = segments(provider.path);
  const same = (a, b) => a.length === b.length && a.every((part, i) => part === b[i] || part === "{}" || b[i] === "{}");
  if (same(have, want)) return "exact";
  // A router mounted under a prefix, such as app.use("/api", router), serves its routes below that prefix.
  if (have.length >= 1 && want.length > have.length && same(have, want.slice(want.length - have.length))) return "suffix";
  return null;
}
const methodFits = (provider, consumer) => provider.method === "ANY" || consumer.method === "ANY" || provider.method === consumer.method ||
  provider.methods?.includes(consumer.method);
const where = (row) => `${row.repo} ${row.file}:${row.line}`;
const call = (row) => `${row.method} ${row.path} (${where(row)})`;

function destination({ origin }) {
  if (!origin) return "relative URL";
  return /^\$?\{/.test(origin) ? `${origin} (base URL set in code)` : origin;
}

function byKey(rows, key) {
  const groups = new Map();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

function groupLines(lines, groups, limit) {
  for (const [name, list] of groups.slice(0, limit)) {
    lines.push(`  ${name}: ${list.slice(0, 4).map(call).join(", ")}${list.length > 4 ? `, +${list.length - 4} more` : ""}`);
  }
  if (groups.length > limit) lines.push(`  +${groups.length - limit} more`);
}

function httpReport(rows, lines, scope) {
  const providers = rows.filter((row) => row.kind === "http" && row.role === "provider");
  const consumers = rows.filter((row) => row.kind === "http" && row.role === "consumer" && !row.external);
  const external = rows.filter((row) => row.kind === "http" && row.role === "consumer" && row.external);
  if (!providers.length && !consumers.length && !external.length) {
    lines.push("HTTP: no routes or calls found.");
    return;
  }
  const hosts = byKey(external, (row) => row.origin);
  const matched = [];
  let sameRepo = 0;
  const missing = [];
  const mismatched = [];
  const used = new Set();
  for (const consumer of consumers) {
    const candidates = providers.map((provider) => ({ provider, match: routeMatch(provider, consumer) })).filter(({ match }) => match);
    const fitting = candidates.filter(({ provider }) => methodFits(provider, consumer));
    const best = fitting.find(({ match }) => match === "exact") ?? fitting[0];
    if (best) {
      used.add(best.provider);
      if (best.provider.repo !== consumer.repo) matched.push({ consumer, ...best });
      else sameRepo++;
    } else if (candidates.length) mismatched.push({ consumer, methods: [...new Set(candidates.map(({ provider }) => `${provider.method} in ${provider.repo}`))] });
    else missing.push(consumer);
  }
  lines.push(`HTTP: ${providers.length} routes, ${consumers.length} internal calls (${sameRepo} served in the same repo), ${external.length} external calls to ${hosts.length} hosts.`);
  if (matched.length) {
    lines.push(`Cross-repo calls with a matching route (${matched.length}):`);
    for (const { consumer, provider, match } of matched.slice(0, 25)) {
      lines.push(`  ${consumer.method} ${consumer.path}: ${where(consumer)} -> ${where(provider)}${match === "suffix" ? ` (route ${provider.path}; mount prefix not verified)` : ""}`);
    }
  }
  if (mismatched.length) {
    lines.push(`Calls whose path matches but method does not (${mismatched.length}):`);
    for (const { consumer, methods } of mismatched.slice(0, 15)) lines.push(`  ${consumer.method} ${consumer.path}: ${where(consumer)}; routes have ${methods.join(", ")}`);
  }
  if (missing.length) {
    lines.push(`Calls with no matching route in ${scope} (${missing.length}), by destination:`);
    groupLines(lines, byKey(missing, destination), 12);
  }
  if (hosts.length) {
    lines.push(`External hosts called (${hosts.length}):`);
    groupLines(lines, hosts, 12);
  }
  const unused = providers.filter((provider) => !used.has(provider));
  if (unused.length) {
    const byRepo = new Map();
    for (const provider of unused) byRepo.set(provider.repo, [...(byRepo.get(provider.repo) ?? []), provider]);
    lines.push(`Routes not called from ${scope} (${unused.length}; may serve outside clients):`);
    for (const [repo, list] of byRepo) lines.push(`  ${repo}: ${list.slice(0, 8).map((p) => `${p.method} ${p.path}`).join(", ")}${list.length > 8 ? `, +${list.length - 8} more` : ""}`);
  }
}

function namedReport(rows, kind, heading, lines, scope) {
  const names = new Map();
  for (const row of rows.filter((entry) => entry.kind === kind)) {
    if (!names.has(row.name)) names.set(row.name, { provider: new Set(), consumer: new Set() });
    names.get(row.name)[row.role].add(row.repo);
  }
  const shared = [...names].filter(([, sides]) => new Set([...sides.provider, ...sides.consumer]).size > 1);
  const orphan = [...names].filter(([, sides]) => sides.consumer.size && !sides.provider.size);
  const unused = kind === "topic" ? [...names].filter(([, sides]) => sides.provider.size && !sides.consumer.size) : [];
  // Env reads count as unset only when the scan saw an env, compose or Docker file to define them in.
  const unset = kind === "env" && [...names.values()].some((sides) => sides.provider.size) ? orphan : [];
  const list = (entries) => entries.slice(0, 15).map(([name]) => name).join(", ");
  if (!shared.length && !(kind === "topic" ? orphan.length + unused.length : unset.length)) return;
  lines.push(`${heading}: ${names.size} names.`);
  if (shared.length) {
    lines.push(`  Used by more than one repo (${shared.length}):`);
    for (const [name, { provider, consumer }] of shared.slice(0, 20)) {
      lines.push(`    ${name}: ${kind === "env" ? "defined" : "published"} in ${[...provider].join(", ") || "none"}; ${kind === "env" ? "read" : "consumed"} in ${[...consumer].join(", ") || "none"}`);
    }
  }
  if (orphan.length && kind === "topic") lines.push(`  Consumed but never published in ${scope} (${orphan.length}): ${list(orphan)}`);
  if (unused.length) lines.push(`  Published but never consumed in ${scope} (${unused.length}): ${list(unused)}`);
  if (unset.length) lines.push(`  Read but never defined in env, compose or Docker files in ${scope} (${unset.length}): ${list(unset)}`);
}

// `scope` names what was scanned in the report: "the stack" or "this repo".
export function contractReport(scans, scope = "the stack") {
  const rows = scans.flatMap((scan) => scan.rows ?? []);
  const what = scans.length === 1 ? scans[0].repo : `${scans.length} repos`;
  const lines = [
    `Contracts from a text scan of ${what}. Treat matches as leads; verify in code before relying on them.`,
    `Scanned: ${scans.map((scan) => scan.error ? `${scan.repo} failed (${scan.error})` : `${scan.repo} ${scan.rows.length} rows${scan.truncated ? " (truncated)" : ""}`).join("; ")}`,
  ];
  httpReport(rows, lines, scope);
  namedReport(rows, "env", "Environment variables", lines, scope);
  namedReport(rows, "topic", "Message topics and events", lines, scope);
  return lines.join("\n");
}
