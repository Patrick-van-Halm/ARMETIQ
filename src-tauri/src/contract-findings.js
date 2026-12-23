import { redactTranscriptText } from "./transcript-redaction.js";

const ordinal = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const safe = (value) => redactTranscriptText(value).replace(/\p{Cc}/gu, " ");
const location = ({ repo, file, line, column }) => ({ repo, file, line, column });
const where = ({ repo, file, line, column }) => `${repo} ${file}:${line}${column ? `:${column}` : ""}`;
const routeName = (row) => `${row.methods?.join("/") ?? row.method} ${row.path ?? "(URL not established)"}`;
const identity = (row) => row.kind === "http" ? routeName(row) : row.name;
const rowOrder = (a, b) => ordinal(a.repo, b.repo) || ordinal(identity(a), identity(b)) || ordinal(a.kind, b.kind) ||
  ordinal(a.file, b.file) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0) || ordinal(a.role, b.role);

function finding(row, state, evidence, reason, partners = []) {
  return { project: row.repo, kind: row.kind, role: row.role, source: identity(row),
    targets: [...new Set(partners.map(identity))], evidence, state, locations: [location(row), ...partners.map(location)],
    reason, partners, observation: row };
}

function routeParts(path) { return path.split("/").filter(Boolean); }

function pathRank(provider, want) {
  const offset = want.length - provider.length;
  if (offset < 0 || (offset > 0 && !provider.length)) return 0;
  const pairs = provider.map((part, i) => [part, want[offset + i]]);
  const variable = (part) => part.includes("{}") || part.includes("*");
  if (pairs.some(([have, need]) => have !== need && !variable(have) && !variable(need))) return 0;
  if (offset > 0) return 1;
  return pairs.some(([have, need]) => variable(have) || variable(need)) ? 2 : 3;
}

function methodRank(provider, consumer) {
  if (["ANY", "UNKNOWN"].includes(consumer.method)) return 1;
  if (provider.methods?.length) return provider.methods.includes(consumer.method) ? (provider.methods.length === 1 ? 3 : 2) : 0;
  if (provider.method === consumer.method) return 3;
  return ["ANY", "UNKNOWN"].includes(provider.method) ? 1 : 0;
}

function matchHttp(row, providers, partial) {
  if (row.uncertain) return finding(row, "unresolved", "text", row.uncertain);
  if (row.external) return finding(row, "unresolved", "normalized route", `External HTTP call to ${row.origin}; outside the repository comparison`);
  const want = routeParts(row.path);
  let highest = 0;
  let best = [];
  const wrongMethods = [];
  for (const { provider, parts } of providers) {
    const path = pathRank(parts, want);
    if (!path) continue;
    const method = methodRank(provider, row);
    if (!method) {
      if (path > 1 && !row.dynamicBase) wrongMethods.push(provider);
      continue;
    }
    const rank = path * 4 + method;
    if (rank > highest) {
      highest = rank;
      best = [provider];
    } else if (rank === highest) best.push(provider);
  }
  if (highest) {
    const suffix = highest < 8;
    const evidence = suffix ? "suffix" : "normalized route";
    const evidenceReason = suffix ? "suffix only; mount prefix unverified" : "compatible route and method";
    if (best.length > 1) return finding(row, "ambiguous", evidence, `Equal-best route candidates (${evidenceReason})`, best);
    const related = best[0].repo === row.repo ? "Same-repo" : "Cross-repo";
    const origin = row.dynamicBase ? "; dynamic base URL; destination unverified" : row.origin ? `; destination ${row.origin} not verified` : "";
    return finding(row, "inferred", evidence, `${related} HTTP match (${evidenceReason}${origin}); verify service identity`, best);
  }
  if (row.dynamicBase) return finding(row, "unresolved", "text", "Dynamic base URL; destination not established");
  const coverage = partial ? "; unconfirmed under incomplete scan coverage" : " in the observed scope";
  if (wrongMethods.length) return finding(row, "unresolved", "normalized route", `HTTP method mismatch${coverage}`, wrongMethods);
  return finding(row, "unresolved", "normalized route", `No matching route${coverage}`);
}

function namedIndex(rows) {
  const index = new Map();
  for (const row of rows) {
    if (row.kind === "http") continue;
    const key = `${row.kind}\0${row.role}\0${row.name}`;
    const bucket = index.get(key);
    if (bucket) bucket.push(row);
    else index.set(key, [row]);
  }
  return index;
}

function namedFinding(row, names, partial) {
  const kind = row.kind === "env" ? "Environment variable" : "Topic";
  const counterpart = row.role === "consumer" ? "provider" : "consumer";
  const matches = names.get(`${row.kind}\0${counterpart}\0${row.name}`) ?? [];
  if (!matches.length) return finding(row, "unresolved", "text", `${kind}: no observed ${counterpart}${partial ? "; unconfirmed under incomplete scan coverage" : ""}`);
  // Consumers already carry locations of their matching providers, including matches within one repo.
  if (row.role === "provider") return null;
  const related = matches.some((match) => match.repo !== row.repo) ? "Cross-repo" : "Same-repo";
  return finding(row, "inferred", "text", `${related} ${kind.toLowerCase()} name matches; verify runtime wiring`, matches);
}

/** Classify once over all selected projects, before any query, paging or transport limits. */
export function classifyContracts(scans) {
  const partial = scans.some((scan) => scan.error || scan.truncated || scan.capped);
  const rows = new Map();
  for (const { rows: observations = [] } of scans) {
    for (const row of observations) {
      const key = JSON.stringify([row.repo, row.kind, row.role, row.file, row.line, row.column, identity(row), row.origin, row.dynamicBase, row.uncertain]);
      if (!rows.has(key)) rows.set(key, row);
    }
  }
  const ordered = [...rows.values()].sort(rowOrder);
  const providers = ordered.filter((row) => row.kind === "http" && row.role === "provider" && row.path && !row.uncertain)
    .map((provider) => ({ provider, parts: routeParts(provider.path) }));
  const names = namedIndex(ordered);
  return ordered.flatMap((row) => {
    const entry = row.kind !== "http" ? namedFinding(row, names, partial) : row.role === "consumer" ? matchHttp(row, providers, partial)
      : finding(row, row.uncertain ? "unresolved" : "inferred", row.uncertain ? "text" : "declaration", row.uncertain ?? "HTTP route declaration");
    return entry ? [entry] : [];
  });
}

function renderFinding(entry) {
  const { observation, partners, state, evidence, reason } = entry;
  const detail = observation.kind === "http" && observation.role === "consumer"
    ? observation.dynamicBase ? " via dynamic base URL" : observation.origin ? ` via ${observation.origin}` : "" : "";
  const endpoints = `${observation.kind.toUpperCase()} ${observation.role} ${identity(observation)}${detail} (${where(observation)})`;
  const locations = partners.map((row) => `${identity(row)} (${where(row)})`).join(", ");
  const verdict = `${state}; ${evidence}: ${reason}.`;
  if (!locations) return { text: safe(`${endpoints} — ${verdict}`) };
  const search = safe(`${endpoints} → ${locations} — ${verdict}`);
  const label = state === "ambiguous" ? "ambiguous candidates" : state === "unresolved" ? "incompatible candidates" : "possible matches";
  const text = state === "ambiguous"
    ? `${endpoints} — ${label}: ${locations} — ${verdict}`
    : `${endpoints} — ${verdict} ${label}: ${locations}`;
  return { text: safe(text), search };
}

export function contractError(message) {
  const text = safe(message);
  return { text, isError: true, findings: [], diagnostics: [text] };
}

export function contractReport(scans, scope = "selected stack projects") {
  const ordered = scans.toSorted((a, b) => ordinal(a.repo, b.repo));
  const unavailable = ordered.filter((scan) => scan.error).length;
  const incomplete = unavailable > 0 || ordered.some((scan) => scan.truncated || scan.capped);
  const isError = unavailable === ordered.length;
  const diagnostics = [
    `Contracts scope (${scope}): ${ordered.map(({ repo }) => repo).join(", ")}.`,
    `Scan coverage: ${isError ? "failed" : incomplete ? "partial; observations are a lower bound" : "complete within supported text-pattern scope"}. Matches are leads; contexts outside matching lines and generated/runtime wiring are not verified.`,
  ];
  for (const { repo, error, truncated, capped } of ordered) {
    if (error) diagnostics.push(`${repo} unavailable: contract search failed.`);
    else {
      if (truncated) diagnostics.push(`${repo}: scan output cap reached.`);
      if (capped) diagnostics.push(`${repo}: possible per-file match cap reached in ${capped} file(s).`);
    }
  }
  const findings = classifyContracts(ordered).map(renderFinding);
  const notes = diagnostics.map(safe);
  const text = [...notes, ...findings.map((entry) => entry.text), ...(!findings.length && !isError ? ["No matching observations."] : [])].join("\n");
  return { text, isError, findings, diagnostics: notes };
}
