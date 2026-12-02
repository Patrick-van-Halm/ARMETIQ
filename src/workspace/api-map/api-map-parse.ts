export type Hit = { file: string; line: number; text: string };

export type Endpoint = {
  kind: "http" | "tauri";
  role: "provider" | "consumer";
  /** HTTP method, `ANY`, or empty for Tauri commands. */
  method: string;
  /** Normalized HTTP path or Tauri command name. */
  name: string;
  /** Where a call is sent: a host, a base URL expression such as `${API}`, or absent when relative. */
  origin?: string;
  file: string;
  line: number;
  text: string;
};

type Call = { hit: Hit; later: Hit[] };

// A string literal in double quotes, single quotes or backticks.
const literal = String.raw`(?:"([^"]*)"|'([^']*)'|\x60([^\x60]*)\x60)`;
const verbs = "get|post|put|patch|delete";
const tauriCall = /\binvoke\s*(?:<[^>]*>)?\(\s*["'`](\w+)["'`]/;
const invokeOpen = /\binvoke\s*[<(]/;
const fetchCall = new RegExp(String.raw`\bfetch\s*\(\s*${literal}`);
const fetchOpen = /\bfetch\s*\(/;
const fetchMethod = /\bmethod\s*:\s*["'`](\w+)/i;
// The first argument of a call wrapped onto its own line, possibly after `>(`.
const wrappedLiteral = new RegExp(
  String.raw`^\s*(?:[^"'\x60]*>\s*\()?\s*${literal}`,
);
const clientCall = new RegExp(
  String.raw`\b(?:axios|requests|httpx|ky|client|http|api|\$http|session|this\.http)\.(${verbs})\s*\(\s*f?${literal}`,
  "i",
);
const decorator = new RegExp(
  String.raw`@\s*[\w.]+\.(${verbs}|route|api_route)\s*\(\s*${literal}`,
  "i",
);
const serverRoute = new RegExp(
  String.raw`\b(?:app|router|server|routes|r|e|g|mux|fastify|hono|group|v\d)\.(${verbs}|all)\s*\(\s*${literal}`,
  "i",
);
const handleFunc = new RegExp(
  String.raw`\b\w+\.Handle(?:Func)?\s*\(\s*${literal}`,
);
const tauriAttribute = /#\[tauri::command/;
const rustFn = /\bfn\s+(\w+)/;
const fileLike = /\.(?!json$)[a-z0-9]{1,5}$/i;

function captured(match: RegExpMatchArray, from: number) {
  return match[from] ?? match[from + 1] ?? match[from + 2] ?? "";
}

/** Reduces a URL or route to a comparable path, or null if it is not one. */
function normalizePath(raw: string): string | null {
  let path = raw.trim().replace(/^https?:\/\/[^/]*/i, "");
  // Drop a leading base such as `${API}` or Python's `{BASE}`.
  path = path.replace(/^(?:\$?\{[^}]*\})+(?=\/)/, "");
  path = path.split(/[?#]/)[0] ?? "";
  if (!path.startsWith("/")) return null;
  const segments = path
    .split("/")
    .filter(Boolean)
    .map((segment) =>
      /^[:*]|[{}<>[\]]/.test(segment) || segment.includes("${")
        ? "{}"
        : segment,
    );
  if (fileLike.test(segments.at(-1) ?? "")) return null;
  return `/${segments.join("/")}`;
}

/** The part of a call's URL before its path: a host or a base URL expression. */
function origin(raw: string): string | undefined {
  const url = raw.trim();
  const host = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1];
  if (host) return host;
  return /^(?:\$?\{[^}]*\})+(?=\/)/.exec(url)?.[0];
}

function http(
  role: Endpoint["role"],
  method: string,
  raw: string,
  hit: Hit,
): Endpoint[] {
  let url = raw;
  let verb = method;
  // Go 1.22 patterns put the method in the route: "GET /users/{id}".
  const inline = /^([A-Z]+)\s+(\/.*)$/.exec(url);
  if (inline?.[1] && inline[2]) {
    verb = inline[1];
    url = inline[2];
  }
  const name = normalizePath(url);
  if (!name) return [];
  const from = role === "consumer" ? origin(url) : undefined;
  return [
    {
      kind: "http",
      role,
      method: verb.toUpperCase(),
      name,
      ...(from && { origin: from }),
      ...hit,
    },
  ];
}

function tauri(role: Endpoint["role"], name: string, hit: Hit): Endpoint[] {
  return [{ kind: "tauri", role, method: "", name, ...hit }];
}

// Finds a call's first argument on a following line, before the next call.
function wrapped(later: Hit[], opener: RegExp) {
  for (const hit of later) {
    if (opener.test(hit.text)) return null;
    const match = wrappedLiteral.exec(hit.text);
    if (match) return { hit, value: captured(match, 1) };
  }
  return null;
}

function invokeEndpoints({ hit, later }: Call): Endpoint[] {
  const command = tauriCall.exec(hit.text)?.[1];
  if (command) return tauri("consumer", command, hit);
  const found = wrapped(later, invokeOpen);
  return found && /^\w+$/.test(found.value)
    ? tauri("consumer", found.value, found.hit)
    : [];
}

function fetchEndpoints({ hit, later }: Call): Endpoint[] {
  const options = [hit];
  for (const next of later) {
    if (fetchOpen.test(next.text)) break;
    options.push(next);
  }
  const method =
    options.map(({ text }) => fetchMethod.exec(text)?.[1]).find(Boolean) ??
    "GET";
  const direct = fetchCall.exec(hit.text);
  if (direct) return http("consumer", method, captured(direct, 1), hit);
  const found = wrapped(later, fetchOpen);
  return found ? http("consumer", method, found.value, found.hit) : [];
}

function flaskMethods(text: string) {
  const list = /methods\s*=\s*[[(]([^\])]*)[\])]/.exec(text)?.[1];
  const methods = list?.match(/\w+/g);
  return methods?.length ? methods : ["GET"];
}

function routeEndpoints(hit: Hit): Endpoint[] {
  const { text } = hit;
  const decorated = decorator.exec(text);
  if (decorated?.[1]) {
    const kind = decorated[1].toLowerCase();
    const url = captured(decorated, 2);
    if (kind === "route")
      return flaskMethods(text).flatMap((verb) =>
        http("provider", verb, url, hit),
      );
    return http("provider", kind === "api_route" ? "ANY" : kind, url, hit);
  }
  const client = clientCall.exec(text);
  if (client?.[1]) return http("consumer", client[1], captured(client, 2), hit);
  const route = serverRoute.exec(text);
  if (route?.[1]) {
    const verb = route[1].toLowerCase() === "all" ? "ANY" : route[1];
    return http("provider", verb, captured(route, 2), hit);
  }
  const handled = handleFunc.exec(text);
  return handled ? http("provider", "ANY", captured(handled, 1), hit) : [];
}

function lineEndpoints(call: Call): Endpoint[] {
  const { hit, later } = call;
  if (tauriAttribute.test(hit.text)) {
    const fn = later.find(({ text }) => rustFn.test(text));
    const name = fn && rustFn.exec(fn.text)?.[1];
    return fn && name ? tauri("provider", name, fn) : [];
  }
  if (invokeOpen.test(hit.text)) return invokeEndpoints(call);
  if (fetchOpen.test(hit.text)) return fetchEndpoints(call);
  return routeEndpoints(hit);
}

function uniqueLines(hits: Hit[]) {
  const byLine = new Map(hits.map((hit) => [`${hit.file}:${hit.line}`, hit]));
  return [...byLine.values()].sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
  );
}

/** Turns `git grep` lines into API providers and consumers. */
export function parseHits(hits: Hit[]): Endpoint[] {
  const sorted = uniqueLines(hits);
  return sorted.flatMap((hit, index) => {
    const later: Hit[] = [];
    for (
      let next = sorted[index + 1], i = index + 1;
      next;
      next = sorted[++i]
    ) {
      if (next.file !== hit.file || next.line - hit.line > 5) break;
      later.push(next);
    }
    return lineEndpoints({ hit, later });
  });
}
