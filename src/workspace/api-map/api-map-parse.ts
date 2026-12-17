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
  /** The helper's opaque base URL may already contain the API prefix. */
  baseMayIncludeApi?: true;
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
const nestController = new RegExp(
  String.raw`^\s*@Controller\(\s*(?:${literal}\s*)?\)`,
);
const nestRoute = new RegExp(
  String.raw`^\s*@(${verbs}|all)\(\s*(?:${literal}\s*)?\)`,
  "i",
);
const nestPrefix = new RegExp(
  String.raw`\.setGlobalPrefix\(\s*${literal}\s*[,)]`,
);
const coreRouter =
  /\.createCoreRouter\(\s*["']api::([\w-]+)\.([\w-]+)["']\s*\)/;
const strapiRouteFile = /^(.*\bsrc\/api\/)[\w-]+\/routes\/[^/]+\.[jt]s$/;
const strapiPath = /\bpath\s*:\s*["'](\/[^"']*)["']/;
const strapiMethod = /\bmethod\s*:\s*["'](GET|POST|PUT|PATCH|DELETE)["']/;
const helperUrl = /\x60(\$\{[^}]+\})\/\$\{([\w$]+)\}[?#\x60]/;
const helperCall = new RegExp(String.raw`^\s*${literal}\s*(?=[,)])`);
const httpVerb = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
const facadeCall =
  /\bapi\.(fetchJSON|fetchRaw|fetchBlob|sendMultipartFormData)\s*(?:<[^()]*>)?\(/;
const facadeArguments = new RegExp(String.raw`^\s*${literal}\s*([,)])\s*`);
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

function facadeEndpoints(
  { hit, later }: Call,
  open: RegExpExecArray,
): Endpoint[] {
  // These API client methods take a path and an optional HTTP verb, not fetch options.
  const args = hit.text.slice(open.index + open[0].length);
  const tail = later.map(({ text }) => text).join("\n");
  // aislop-ignore-next-line security/shell-injection -- RegExp.exec on scanned source text; nothing is executed.
  const match = facadeArguments.exec(`${args}\n${tail}`);
  if (!match) return [];
  const rest = `${args}\n${tail}`.slice(match[0].length);
  const verb =
    match[4] === "," && !rest.startsWith(")") && open[1] !== "fetchBlob"
      ? /^["']([A-Z]+)["']\s*[,)]/.exec(rest)?.[1]
      : open[1] === "sendMultipartFormData"
        ? "POST"
        : "GET";
  if (!verb || !httpVerb.test(verb)) return [];
  const path = captured(match, 1);
  if (!path || path.startsWith("//")) return [];
  const url = /^(?:\/|https?:\/\/|\$\{)/.test(path) ? path : `/${path}`;
  return http("consumer", verb, url, hit);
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
  const facade = facadeCall.exec(hit.text);
  if (facade) return facadeEndpoints(call, facade);
  return routeEndpoints(hit);
}

function uniqueLines(hits: Hit[]) {
  const byLine = new Map(hits.map((hit) => [`${hit.file}:${hit.line}`, hit]));
  return [...byLine.values()].sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
  );
}

function routePath(...parts: string[]) {
  return `/${parts
    .map((part) => part.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/")}`;
}

function globalPrefixes(files: Map<string, Hit[]>) {
  const prefixes = new Map<string, string>();
  for (const [file, hits] of files) {
    const scope = /^((?:[^/]+\/)*?)(?:src\/)?main\.[jt]s$/.exec(file)?.[1];
    if (scope === undefined) continue;
    const matches = hits
      .map(({ text }) => nestPrefix.exec(text))
      .filter((match) => match !== null);
    if (matches.length === 1 && matches[0])
      prefixes.set(scope, captured(matches[0], 1));
  }
  return [...prefixes.entries()].sort(([a], [b]) => b.length - a.length);
}

function strapiEndpoints(hit: Hit, files: Map<string, Hit[]>, nearby: Hit[]) {
  const { file, text } = hit;
  const root = strapiRouteFile.exec(file)?.[1];
  if (!root) return [];
  const core = coreRouter.exec(text);
  if (core?.[1] && core[2]) {
    const schema = files.get(
      `${root}${core[1]}/content-types/${core[2]}/schema.json`,
    );
    const plural = schema
      ?.map(({ text }) => /"pluralName"\s*:\s*"([\w-]+)"/.exec(text)?.[1])
      .find(Boolean);
    if (
      !plural ||
      schema?.some(({ text }) => /"kind"\s*:\s*"singleType"/.test(text))
    )
      return [];
    const collection = routePath("api", plural);
    return [
      ...["GET", "POST"].flatMap((method) =>
        http("provider", method, collection, hit),
      ),
      ...["GET", "PUT", "DELETE"].flatMap((method) =>
        http("provider", method, `${collection}/{}`, hit),
      ),
    ];
  }
  const path = strapiPath.exec(text)?.[1];
  if (!path) return [];
  const method =
    strapiMethod.exec(text)?.[1] ??
    nearby
      .filter(({ line }) => Math.abs(line - hit.line) === 1)
      .map(({ text }) => strapiMethod.exec(text)?.[1])
      .find(Boolean);
  return method ? http("provider", method, routePath("api", path), hit) : [];
}

function helperDefinitions(hits: Hit[]) {
  const helpers = new Map<string, string>();
  if (!hits.some(({ text }) => fetchOpen.test(text))) return helpers;
  for (const [index, hit] of hits.entries()) {
    const url = helperUrl.exec(hit.text);
    if (!url?.[1] || !url[2]) continue;
    const beforeUrl = hit.text.slice(0, url.index);
    const variable = /\b(?:const|let)\s+([\w$]+)\s*=\s*$/.exec(beforeUrl)?.[1];
    const usedAsUrl =
      /\b(?:fetch|new URL)\(\s*$/.test(beforeUrl) ||
      (variable &&
        hits
          .slice(index + 1, index + 6)
          .some(
            ({ text, line }) =>
              line - hit.line <= 5 &&
              /\b(?:fetch|new URL)\(\s*([\w$]+)\s*[,)]/.exec(text)?.[1] ===
                variable,
          ));
    if (!usedAsUrl) continue;
    const signature = hits
      .slice(Math.max(0, index - 5), index)
      .filter(({ line }) => hit.line - line <= 5)
      .map(({ text }) => text)
      .concat(beforeUrl)
      .join("\n");
    const declaration =
      /^\s*(?:(?:export|private|protected|public|static|async)\s+)*(?:(function)\s+)?([\w$]+)(?:<[^()]*>)?\(\s*([\w$]+)\s*(?::\s*string\b|(?=[,)]))[^(){}]*\)\s*(?::[^{}\n]+)?\{[^{}]*$/gm;
    const match = [...signature.matchAll(declaration)].at(-1);
    if (match?.[2] && match[3] === url[2]) {
      const name = match[1] ? match[2] : `this.${match[2]}`;
      helpers.set(name, helpers.has(name) ? "" : url[1]);
    }
  }
  return helpers;
}

function helperEndpoints(hit: Hit, helpers: Map<string, string>): Endpoint[] {
  if (!helpers.size) return [];
  for (const call of hit.text.matchAll(
    /(?<![\w$.])(?:this\.)?[\w$]+(?:<[^()]*>)?\(/g,
  )) {
    const base = helpers.get(call[0].split(/[<(]/)[0] ?? "");
    if (!base) continue;
    const literal = helperCall.exec(
      hit.text.slice(call.index + call[0].length),
    );
    const name = literal && captured(literal, 1);
    // Only same-file literal calls with a path-shaped value and a parameterized URL qualify.
    // Treat these as GET (fetch's default); the opaque base might already end in /api.
    if (name && /^[\w/-]+$/.test(name)) {
      return http("consumer", "GET", `${base}${routePath(name)}`, hit).map(
        (endpoint) => ({ ...endpoint, baseMayIncludeApi: true }),
      );
    }
  }
  return [];
}

/** Turns `git grep` lines into API providers and consumers. */
export function parseHits(hits: Hit[]): Endpoint[] {
  const files = new Map<string, Hit[]>();
  for (const hit of uniqueLines(hits)) {
    const existing = files.get(hit.file);
    if (existing) existing.push(hit);
    else files.set(hit.file, [hit]);
  }
  const prefixes = globalPrefixes(files);
  return [...files].flatMap(([file, lines]) => {
    const prefix =
      prefixes.find(([scope]) => file.startsWith(scope))?.[1] ?? "";
    const helpers = helperDefinitions(lines);
    let controller: string | null = null;
    return lines.flatMap((hit, index) => {
      const { text } = hit;
      const later = lines
        .slice(index + 1, index + 6)
        .filter((next) => next.line - hit.line <= 5);
      if (/^\s*@Controller\b/.test(text)) {
        const match = nestController.exec(text);
        controller = match ? captured(match, 1) : null;
      }
      const route = nestRoute.exec(text);
      if (controller !== null && route?.[1]) {
        const method = route[1].toUpperCase();
        return http(
          "provider",
          method === "ALL" ? "ANY" : method,
          routePath(prefix, controller, captured(route, 2)),
          hit,
        );
      }
      return [
        ...lineEndpoints({ hit, later }),
        ...strapiEndpoints(
          hit,
          files,
          [lines[index - 1], lines[index + 1]].filter(
            (line) => line !== undefined,
          ),
        ),
        ...helperEndpoints(hit, helpers),
      ];
    });
  });
}
