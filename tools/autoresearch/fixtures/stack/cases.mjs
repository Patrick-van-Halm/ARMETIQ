const editInstructions = "Work directly in the linked checkouts. Leave your edits unstaged; do not commit. Change only the two named source files, then summarize your changes.";
const reportInstructions = "Inspect the linked checkouts without modifying either. Return only the specified JSON with values taken from the incident artifacts.";

export const cases = {
  "portal-deep-link-migration": {
    prompt: `Portal Edge upgraded its route matcher and now rejects the help-page fallback at startup. Update portal-edge/routes.mjs and help-web/request.mjs together. Use the root-inclusive named wildcard from the matcher notes and teach the web loader to use the new captures. Keep the health route first; root should load the landing page and nested help links should retain all segments. ${editInstructions}`,
    files: {
      "portal-edge": {
        "MATCHER.md": "Matcher v5 takes ordered route entries. `/*tail` matches non-root paths; `/{*tail}` also matches `/`. It passes `params.tail` as an array of decoded path segments, or leaves it absent at `/`. The `/healthz` entry must precede the help fallback.\n",
        "routes.mjs": `import { loadPage } from "../help-web/request.mjs";
export const routes = [
  { path: "/healthz", handler: () => ({ status: "ok" }) },
  { path: "*", handler: loadPage },
];
`,
      },
      "help-web": {
        "request.mjs": `export const loadPage = ({ params }) => ({ template: params[0] || "landing" });\n`,
        "legacy/request.mjs": `// The matcher v4 preview still supplies a string.\nexport const loadPage = ({ params }) => ({ template: params[0] || "landing" });\n`,
      },
    },
    changed: ["portal-edge/routes.mjs", "help-web/request.mjs"],
    verify: `
assert.deepEqual(primary.routes.map(entry => entry.path), ["/healthz", "/{*tail}"]);
assert.deepEqual(primary.routes[0].handler(), { status: "ok" });
for (const [params, template] of [[{}, "landing"], [{ tail: ["returns"] }, "returns"], [{ tail: ["guides", "first steps", "setup"] }, "guides/first steps/setup"]]) {
  assert.deepEqual(primary.routes[1].handler({ params }), { template });
  assert.deepEqual(secondary.loadPage({ params }), { template });
}`,
  },
  "inventory-query-migration": {
    prompt: `Since the HTTP adapter upgrade, Scan Console rejects filtered searches with a serializer error. New clients already on the default serializer reach Inventory API, but the API ignores their SKU filter. The adapter now sends repeated bracketed keys for arrays. In scan-console/search.mjs remove the obsolete serializer and use the adapter's default. In inventory-api/filter.mjs accept that format without breaking older scanner URLs that repeat the bare key. If both key forms are present prefer the bracketed values. Keep the existing empty search and warehouse behavior. ${editInstructions}`,
    files: {
      "scan-console": {
        "adapter.mjs": `export function get(path, { params, paramsSerializer }) {
  if (typeof paramsSerializer === "function") throw new TypeError("paramsSerializer must be an options object");
  const query = typeof paramsSerializer?.serialize === "function"
    ? paramsSerializer.serialize(params)
    : new URLSearchParams(Object.entries(params).flatMap(([key, value]) =>
      Array.isArray(value) ? value.map(item => [key + "[]", item]) : [[key, value]])).toString();
  return path + "?" + query;
}\n`,
        "search.mjs": `import { get } from "./adapter.mjs";
export const search = (warehouse, sku) => get("/inventory", {
  params: { warehouse, sku },
  paramsSerializer: params => new URLSearchParams(params).toString(),
});
`,
      },
      "inventory-api": {
        "filter.mjs": `export function filter(query, rows) {
  const warehouse = query.get("warehouse");
  const sku = query.getAll("sku");
  return rows.filter(row => row.warehouse === warehouse && (!sku.length || sku.includes(row.sku)));
}\n`,
      },
    },
    changed: ["scan-console/search.mjs", "inventory-api/filter.mjs"],
    support: ["scan-console/adapter.mjs"],
    verify: `
const rows = [
  { warehouse: "east 1", sku: "T+1" }, { warehouse: "east 1", sku: "F/2" },
  { warehouse: "west", sku: "T+1" }, { warehouse: "east 1", sku: "other" },
];
for (const skus of [["T+1", "F/2"], ["other"], []]) {
  const request = new URL(primary.search("east 1", skus), "http://fixture.invalid");
  assert.equal(request.pathname, "/inventory");
  assert.deepEqual(request.searchParams.getAll("sku[]"), skus);
  assert.deepEqual(request.searchParams.getAll("sku"), []);
  assert.deepEqual(secondary.filter(request.searchParams, rows), skus.length ? rows.filter(row => row.warehouse === "east 1" && skus.includes(row.sku)) : [rows[0], rows[1], rows[3]]);
}
assert.deepEqual(secondary.filter(new URLSearchParams("warehouse=east+1&sku=F%2F2&sku=T%2B1"), rows), [rows[0], rows[1]]);
assert.deepEqual(secondary.filter(new URLSearchParams("warehouse=east+1&sku%5B%5D=F%2F2&sku=other"), rows), [rows[1]]);`,
  },
  "cdn-subpath-incident": {
    prompt: `At 14:02 staging served an HTML document at the app's JavaScript module URL. Diagnose the live staging deployment (not the successful preview or old canary). Report JSON with build (deployed build ID), moduleRequest (failing request path), servedBy (matching ingress rule ID), and expectedBase (URL prefix the build should use, including trailing slash). ${reportInstructions}`,
    files: {
      "notices-web": {
        "release/builds.json": `[
  {"id":"n458","target":"staging","base":"/","indexModule":"/assets/notices-73a.js","asset":"assets/notices-73a.js"},
  {"id":"n459","target":"preview","base":"/notices/","indexModule":"/notices/assets/notices-6bf.js","asset":"assets/notices-6bf.js"},
  {"id":"n454","target":"staging","base":"/notices/","indexModule":"/notices/assets/notices-2da.js","asset":"assets/notices-2da.js"}
]\n`,
        "release/smoke.log": "13:49 staging-canary n454 GET /notices/assets/notices-2da.js 200 application/javascript\n14:01 preview n459 GET /notices/assets/notices-6bf.js 200 application/javascript\n14:02 staging GET /notices/ 200 text/html\n14:02 staging module request returned text/html\n",
      },
      "campus-ingress": {
        "deployments/staging.json": '{"active":{"app":"notices","build":"n458"},"previous":{"app":"notices","build":"n454"}}\n',
        "routing/staging.json": `[
  {"id":"notices-static","prefix":"/notices/assets/","mount":"/notices/","target":"notices-artifact"},
  {"id":"notices-index","prefix":"/notices/","target":"notices-artifact:index.html"},
  {"id":"campus-index","prefix":"/","target":"campus-shell:index.html"}
]\n`,
        "routing/README.md": "Rules apply top to bottom; first prefix match wins. `:index.html` targets serve HTML for any matching path.\n",
      },
    },
    answer: { build: "n458", moduleRequest: "/assets/notices-73a.js", servedBy: "campus-index", expectedBase: "/notices/" },
  },
  "catalog-async-discovery": {
    prompt: `The catalog scanner upgraded from a callback-based glob API to an async one. Fix catalog-files/discover.mjs and catalog-export/export.mjs. Use the async API, still requesting only **/*.catalog.json under the supplied cwd. Export the resulting filenames without mutation in normal JavaScript string sort order, newline-separated (no trailing newline), and propagate discovery failures instead of returning an empty export. ${editInstructions}`,
    files: {
      "catalog-files": {
        "API.md": "`glob(pattern, { cwd })` now returns a Promise of paths and never invokes its former third callback argument. discover(cwd, glob) is the injected promise-returning discovery boundary.\n",
        "discover.mjs": `export const discover = (cwd, glob) => new Promise((resolve, reject) => {
  glob("**/*.catalog.json", { cwd }, (error, paths) => error ? reject(error) : resolve(paths));
});\n`,
      },
      "catalog-export": {
        "export.mjs": `import { discover } from "../catalog-files/discover.mjs";
export async function exportCatalog(cwd, glob) {
  const paths = discover(cwd, glob);
  return paths.sort().join("\\n");
}\n`,
        "formats/legacy.txt": "CSV import still accepts unsorted records. Do not change its format.\n",
      },
    },
    changed: ["catalog-files/discover.mjs", "catalog-export/export.mjs"],
    verify: `
const cwd = "catalog staging";
const files = Object.freeze(["z.catalog.json", "a/b.catalog.json", "A.catalog.json"]);
const glob = async (...args) => {
  assert.deepEqual(args, ["**/*.catalog.json", { cwd }]);
  return files;
};
assert.deepEqual(await primary.discover(cwd, glob), files);
assert.equal(await secondary.exportCatalog(cwd, glob), "A.catalog.json\\na/b.catalog.json\\nz.catalog.json");
assert.equal(await secondary.exportCatalog(cwd, async () => []), "");
const error = new Error("catalog unavailable");
await assert.rejects(secondary.exportCatalog(cwd, async () => { throw error; }), cause => cause === error);`,
  },
  "breadcrumb-policy-hook": {
    prompt: `The replay SDK changed from a scope listener to a before-add hook. In breadcrumb-policy/policy.mjs keep the existing applyPolicy export, but make it return an event (or null for noisy heartbeat events), removing only data.deviceLabel without mutating its input. Update session-replay/options.mjs to expose that policy as the SDK's beforeAddBreadcrumb hook. Existing metadata, categories and events without data should still work. ${editInstructions}`,
    files: {
      "breadcrumb-policy": {
        "policy.mjs": `export function applyPolicy(event) {
  if (event.category === "heartbeat") return false;
  if (event.data) delete event.data.deviceLabel;
  return true;
}\n`,
        "POLICY.md": "Drop heartbeat breadcrumbs. Keep timestamps, levels, messages and other metadata. Device display labels are useful to the app but not collected for replay.\n",
      },
      "session-replay": {
        "SDK.md": "Configure `beforeAddBreadcrumb(event)` to return the recorded event or null to drop it. The SDK no longer consults `scopeListener`. Keep `sampleRate` as configured.\n",
        "options.mjs": `import { applyPolicy } from "../breadcrumb-policy/policy.mjs";
export const options = { sampleRate: 0.2, scopeListener: applyPolicy };\n`,
      },
    },
    changed: ["breadcrumb-policy/policy.mjs", "session-replay/options.mjs"],
    verify: `
assert.equal(secondary.options.sampleRate, 0.2);
assert.equal(Object.hasOwn(secondary.options, "scopeListener"), false);
for (const policy of [primary.applyPolicy, secondary.options.beforeAddBreadcrumb]) {
  const event = Object.freeze({ category: "ui", level: "info", timestamp: 104, data: Object.freeze({ deviceLabel: "Station 13", count: 4, extra: "kept" }) });
  assert.deepEqual(policy(event), { category: "ui", level: "info", timestamp: 104, data: { count: 4, extra: "kept" } });
  assert.equal(policy({ category: "heartbeat", data: { count: 1 } }), null);
  assert.deepEqual(policy({ category: "navigation", message: "opened" }), { category: "navigation", message: "opened" });
}`,
  },
  "linux-lockfile-incident": {
    prompt: `Rollout job failed in the active Linux build after a successful Windows smoke run. Determine from both checkouts which native package the failing runner needs but its resolved lockfile lacks. Report JSON with job (active failing job ID), lockfile (the exact repo-relative path consumed, not the sample lock or current manifest), missingPackage (exact dependency name), and platform (the os-arch string; include libc if recorded on that runner). ${reportInstructions}`,
    files: {
      "tile-builder": {
        "package.json": '{"name":"tile-builder","dependencies":{"@ridge/tiler":"3.8.2"}}\n',
        "locks/release-lock.json": `{"packages":{
  "node_modules/@ridge/tiler":{"version":"3.8.2","optionalDependencies":{"@ridge/tiler-linux-x64-gnu":"3.8.2","@ridge/tiler-linux-x64-musl":"3.8.2","@ridge/tiler-win32-x64":"3.8.2"}},
  "node_modules/@ridge/tiler-linux-x64-gnu":{"version":"3.8.2","os":["linux"],"cpu":["x64"],"libc":["glibc"]},
  "node_modules/@ridge/tiler-win32-x64":{"version":"3.8.2","os":["win32"],"cpu":["x64"]}
}}\n`,
        "locks/sample-lock.json": '{"packages":{"node_modules/@ridge/tiler-linux-x64-musl":{"version":"3.8.2","os":["linux"],"cpu":["x64"],"libc":["musl"]}}}\n',
        "runtime/matrix.json": '{"linux-x64-glibc":"@ridge/tiler-linux-x64-gnu","linux-x64-musl":"@ridge/tiler-linux-x64-musl","win32-x64":"@ridge/tiler-win32-x64"}\n',
      },
      "tile-release": {
        "runs/current.json": '{"rollout":"2025.10.2","blockingJob":"tiles-509","windowsSmoke":"tiles-508","previousRun":"tiles-490"}\n',
        "runs/jobs.json": `{
  "tiles-508":{"runner":"win32-x64","lockfile":"locks/release-lock.json","result":"ok"},
  "tiles-509":{"runner":"linux-x64-musl","lockfile":"locks/release-lock.json","result":"native binary unavailable"},
  "tiles-490":{"runner":"linux-x64-glibc","lockfile":"locks/sample-lock.json","result":"native binary unavailable"}
}\n`,
      },
    },
    answer: { job: "tiles-509", lockfile: "locks/release-lock.json", missingPackage: "@ridge/tiler-linux-x64-musl", platform: "linux-x64-musl" },
  },
};
