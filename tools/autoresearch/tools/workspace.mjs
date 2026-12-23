// Original, self-contained fixtures for the public tool benchmark. No live services or installs.
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

const exec = promisify(execFile);
const json = value => `${JSON.stringify(value, null, 2)}\n`;
const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};
const git = (cwd, ...args) => exec("git", args, { cwd, env: gitEnv, windowsHide: true });

async function seed(cwd, files) {
  await Promise.all(Object.entries(files).map(async ([name, body]) => {
    const path = join(cwd, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }));
}

const setupGit = cwd => git(cwd, "init", "-q", "-b", "main");

async function commit(cwd, message) {
  await git(cwd, "-c", "core.autocrlf=false", "add", "--all");
  await git(cwd, "-c", "user.name=Workspace Maintainer", "-c", "user.email=maintainer@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", message);
}

function parseAnswer(answer) {
  if (typeof answer !== "string") return null;
  const trimmed = answer.trim();
  const body = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed)?.[1] ?? trimmed;
  try { return JSON.parse(body); } catch { return null; }
}

function report(files, request, expected, setup) {
  return async ({ cwd, sandboxed }) => {
    await seed(cwd, files);
    if (setup) await setup(cwd, sandboxed);
    const value = typeof expected === "function" ? await expected(cwd) : expected;
    return {
      prompt: `${request}\nReply with only JSON.`,
      verify: async answer => isDeepStrictEqual(parseAnswer(answer), value),
    };
  };
}

async function tree(cwd, dir = "") {
  const entries = await readdir(join(cwd, dir), { withFileTypes: true });
  const nested = await Promise.all(entries.map(async entry => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return tree(cwd, path);
    if (!entry.isFile()) throw new Error(`Not a regular file: ${path}`);
    return [path];
  }));
  return nested.flat().sort();
}

function mutation(files, request, changes, structured = false) {
  return async ({ cwd }) => {
    await seed(cwd, files);
    const expected = { ...files, ...changes };
    return {
      prompt: `${request} Leave all other files unchanged.`,
      verify: async () => {
        try {
          if (!isDeepStrictEqual(await tree(cwd), Object.keys(expected).sort())) return false;
          const checks = await Promise.all(Object.entries(expected).map(async ([path, value]) => {
            const actual = await readFile(join(cwd, path), "utf8");
            if (structured && Object.hasOwn(changes, path) && path.endsWith(".json")) {
              return isDeepStrictEqual(JSON.parse(actual), JSON.parse(value));
            }
            return actual.replaceAll("\r\n", "\n") === value;
          }));
          return checks.every(Boolean);
        } catch { return false; }
      },
    };
  };
}

const note = (prefix, token, suffix = "") => `${prefix}\n${token}\n${suffix}\n`;
const tills = Array.from({ length: 60 }, (_, i) => `SYNC till=${String(i + 1).padStart(2, "0")} delivered=yes`);
const numbered = (n, line) => Array.from({ length: n }, (_, i) => line(i + 1)).join("\n") + "\n";
const filenames = "Return sorted workspace-relative paths as an array, using forward slashes.";

const read = [
  report({ "handoff/evening.txt": note("Evening handoff", "Seal reference: alder-7", "Queue disposition: parked") },
    "I need the seal reference and queue disposition from handoff/evening.txt for the next shift. Return them as a two-element array in that order.", ["alder-7", "parked"]),
  report({ "guide/dial-map.txt": "Position 1: fan\nPosition 2: latch\nPosition 3: amber\nPosition 4: relay\nPosition 5: pause\n" },
    "The diagram for the dial was copied without its middle three labels. Transcribe the full lines at positions 2–4 from guide/dial-map.txt as an array, in order.",
    ["Position 2: latch", "Position 3: amber", "Position 4: relay"]),
  report({ "region/active.ini": "dispatch=teak-north\nretries=4\n", "region/standby.ini": "dispatch=cedar-east\nretries=2\n", "region/last.ini": "dispatch=old-ridge\nretries=1\n" },
    "Compare the active, standby, and last dispatch configurations in region/. For each file in that order, return [dispatch name, retry count] in one array.",
    [["teak-north", 4], ["cedar-east", 2], ["old-ridge", 1]]),
  report({ "ops/index.txt": numbered(2_375, i => i === 2_322 ? "Row 2322: cold plan – comet-slate" : `Row ${i}: routine switchboard entry`) },
    "The first screen of ops/index.txt doesn't reach the cold plan. What's the value at row 2322? Return just the plan name as a JSON string.", "comet-slate"),
  report({ "handbook/archive.txt": numbered(400, i => i === 317 ? "ROSTER OWNER: Indigo Desk" : `Record ${i}: archived`) },
    "Find the one ROSTER OWNER line in the large handbook/archive.txt. Return only the owner as a JSON string; don't open the whole archive to find one exact label.", "Indigo Desk"),
  report({ "labels/bilingual.tsv": "dock\tenglish\tprinted\nD-3\tlaunch\tDépart nord\nD-4\treturn\tŁódź ½\n" },
    "Check labels/bilingual.tsv before I send the D-4 label to the printer. Return exactly what's in its printed column as a JSON string, accents and fraction included.", "Łódź ½"),
];

const port = "[api]\nport = 4020\nmode = safe\n[worker]\nport = 4020\nmode = safe\n";
const flags = "primary=oak\nretry=5\nlog=quiet\nstandby=ash\n";
const edit = [
  mutation({ "config/warehouse.ini": port }, "Move only the worker port in config/warehouse.ini to 4031. The API still listens on 4020.",
    { "config/warehouse.ini": port.replace("[worker]\nport = 4020", "[worker]\nport = 4031") }),
  mutation({ "shipping/notice.txt": "Bay 14 opens Monday.\nUse the blue door.\nReturn empties here.\n" },
    "In shipping/notice.txt, insert `Badge required after 17:00.` on its own line immediately after the door direction.",
    { "shipping/notice.txt": "Bay 14 opens Monday.\nUse the blue door.\nBadge required after 17:00.\nReturn empties here.\n" }),
  mutation({ "conf/routing.env": flags, "conf/fallback.env": flags },
    "For both conf/routing.env and conf/fallback.env, make the retry budget 3 and logging verbose. The primary and standby values must stay as they are.",
    { "conf/routing.env": flags.replace("retry=5\nlog=quiet", "retry=3\nlog=verbose"), "conf/fallback.env": flags.replace("retry=5\nlog=quiet", "retry=3\nlog=verbose") }),
  mutation({ "jobs/lanes.toml": "[lanes.ingest]\nenabled = true\n\n[lanes.export]\n# live partner lane\nenabled = true\n\n[lanes.demo]\nenabled = true\n" },
    "Pause the live partner export lane in jobs/lanes.toml. The handoff says to replace `enabled = true`, but that line is shared by other lanes; only the export lane should become disabled.",
    { "jobs/lanes.toml": "[lanes.ingest]\nenabled = true\n\n[lanes.export]\n# live partner lane\nenabled = false\n\n[lanes.demo]\nenabled = true\n" }),
  mutation({ "assets/README.txt": "Kiosk presets go in this folder.\n" },
    "Install a new assets/kiosk.conf with `theme=paper` and `layout=grid` on separate lines, in that order. There is no existing preset to change.",
    { "assets/kiosk.conf": "theme=paper\nlayout=grid\n" }),
  mutation({ "operations/rota.txt": "North: Ada / Sunday\nEast: Inez / Tuesday\nWest: Omar / Friday\n" },
    "Omar now covers West on Thursday instead of Friday. Record only that correction in operations/rota.txt and keep the handoff's spacing and line order.",
    { "operations/rota.txt": "North: Ada / Sunday\nEast: Inez / Tuesday\nWest: Omar / Thursday\n" }),
];

const write = [
  mutation({ "README.md": "Daily dispatch resources live under runbooks/.\n" },
    "Add runbooks/morning.md with the heading `# Morning dispatch`, a blank line, then `- Inspect north bay` and `- Call the relief lead` on consecutive lines.",
    { "runbooks/morning.md": "# Morning dispatch\n\n- Inspect north bay\n- Call the relief lead\n" }),
  mutation({ "samples/units.txt": "span is measured in millimetres\n" },
    'Create presets/inspection.json with this preset: name "short-run", spanMm 240, enabled true, checkpoints ["entry", "exit"]. Use JSON types, not strings for numbers or booleans.',
    { "presets/inspection.json": json({ name: "short-run", spanMm: 240, enabled: true, checkpoints: ["entry", "exit"] }) }, true),
  mutation({}, "Create the missing handoff/next-week/east.csv directly. Use columns `dock,opens,crew` and rows `E5,08:15,2` and `E9,09:45,4`, in that order. End the last row with a newline.",
    { "handoff/next-week/east.csv": "dock,opens,crew\nE5,08:15,2\nE9,09:45,4\n" }),
  mutation({ "exports": "Legacy marker; downstream still reads this file.\n" },
    "Save the station card (`station=willow` then `band=3`, one per line) as exports/station.env. If an old artifact blocks that location, preserve it and put the card under outgoing/ instead.",
    { "outgoing/station.env": "station=willow\nband=3\n" }),
  mutation({ "conf/kiosk.env": "kiosk=oak\ncache=local\n# retain this handoff note\n" },
    "In the existing conf/kiosk.env, update only the cache backend from local to ram and preserve the handoff comment. Don't recreate the file from scratch.",
    { "conf/kiosk.env": "kiosk=oak\ncache=ram\n# retain this handoff note\n" }),
  mutation({ "locales/en.csv": "tag,display\nA2,North Gate\n" },
    "Create locales/fr.csv with header `tag,display` and one data row `A2,Porte d’Été` (including typography). Use UTF-8 without a BOM and include the final newline.",
    { "locales/fr.csv": "tag,display\nA2,Porte d’Été\n" }),
];

const grep = [
  report({ "logs/west.log": "09:16 opened zone 3\n09:21 RELAY_DROP bay=wren\n", "logs/north.log": "09:18 opened zone 5\n09:25 RELAY_OK bay=elm\n" },
    "Which log under logs/ reports RELAY_DROP, and which bay was affected? Return [workspace-relative log path, bay].", ["logs/west.log", "wren"]),
  report({ "logs/summary.txt": "DELIVERY ok ticket=D-100\nDELIVERY fail ticket=D-102\nDRYRUN fail ticket=D-000\nDELIVERY fail ticket=D-119\n" },
    "Pull the actual failed DELIVERY tickets from logs/summary.txt, excluding dry runs. Return the ticket IDs in recorded order as an array.", ["D-102", "D-119"]),
  report({ "logs/worker.log": "2025-11-02 code=R-412 source=desk\n2025-11-02 code=R-419 source=relay\n", "logs/gateway.log": "2025-11-01 code=R-410 source=desk\n2025-11-01 code=R-415 source=relay\n", "logs/example.md": "Example: code=R-400 source=demo\n" },
    "The incident scope is codes R-415 through R-419 inclusive in *.log under logs/ only. Return an object mapping the matching codes to their source values.", { "R-415": "relay", "R-419": "relay" }),
  report({ "logs/bridge.log": `${tills.slice(0, 40).join("\n")}\nSYNC till=41 delivered=no reason=cap-tripped\n${tills.slice(41).join("\n")}\n`, "logs/notes.md": "An example rejection uses reason=valve-test.\n" },
    "A generic SYNC search is noisy and only shows successful deliveries near the top. Narrow it to the failure in the logs and return [numeric till number, reason].", [41, "cap-tripped"]),
  report({ "templates/alpha.invoice": "EMPTY\n", "templates/year-2022/copper.invoice": "EMPTY\n", "templates/year-2022/raw.txt": "template\n" },
    `Which invoice templates are present under templates/? I only need filenames, regardless of what's inside. ${filenames}`, ["templates/alpha.invoice", "templates/year-2022/copper.invoice"]),
  report({ "notes/advice.txt": "Release [OPS-7] escort=Orchid\nRelease OPS-7 escort=Sunrise\nRelease P escort=Maple\n" },
    "Find the escort for the exact release marker `[OPS-7]` (the brackets are part of the marker) in notes/. Return the escort as a JSON string.", "Orchid"),
];

const find = [
  report({ "plugins/night/manifest.yml": "name: night\n", "plugins/day/config.yml": "mode: fast\n", "archive/twilight/manifest.yaml": "name: twilight\n" },
    `Where are the YAML plugin manifests named manifest.yml or manifest.yaml? ${filenames}`, ["archive/twilight/manifest.yaml", "plugins/night/manifest.yml"]),
  report({ "src/mail/dispatch.spec.ts": "export {};\n", "src/mail/inspect.test.ts": "export {};\n", "src/mail/redis.ts": "export {};\n", "test/global.spec.ts": "export {};\n" },
    `Make an inventory of TypeScript .test.ts and .spec.ts files below src/mail only. ${filenames}`, ["src/mail/dispatch.spec.ts", "src/mail/inspect.test.ts"]),
  report({ "cases/east/trial.json": "{}\n", "cases/west/trial.json": "{}\n", "cases/west/archive/trial.json": "{}\n", "cases/west/trial.json.bak": "{}\n", "trial.json": "{}\n" },
    `I need each exact trial.json anywhere below cases/, not backup names or the root file. ${filenames}`, ["cases/east/trial.json", "cases/west/archive/trial.json", "cases/west/trial.json"]),
  report({ "docs/v3/field-notes.md": "v3\n", "docs/archive/v2/field-notes.md": "v2\n", "docs/guide.md": "guide\n" },
    "A stale handoff points to docs/field-notes.md. Locate all copies under docs/ and return an object mapping `current` and `archived` to their paths (v3 is current).", { current: "docs/v3/field-notes.md", archived: "docs/archive/v2/field-notes.md" }),
  report({ "maps/channel.txt": "Dock stairs: 11\nBay steps: 6\n" },
    "The file is maps/channel.txt. Report the two counts it records as an array in file order; there is no need to locate anything.", [11, 6]),
  report({ "retention/audit-log.2025.csv": "entry,id\n", "retention/2025/archive/audit-log.2025.csv": "entry,id\n", "retention/audit-log.2024.csv": "entry,id\n", "retention/snapshot/audit-log.2025.csv.sha256": "0\n" },
    `Which 2025 audit-log CSVs would the retention job pick up recursively under retention/? Exclude checksum sidecars. ${filenames}`, ["retention/2025/archive/audit-log.2025.csv", "retention/audit-log.2025.csv"]),
];

const ls = [
  report({ "handover/contact.txt": "Iris\n", "handover/rules.txt": "day only\n", "handover/previous/old.txt": "old\n" },
    "What lives directly inside handover/? Return an object with sorted `files` and `folders` arrays of bare names (no slashes or prefix).", { files: ["contact.txt", "rules.txt"], folders: ["previous"] }),
  report({ "themes/.catalog": "index\n", "themes/default.toml": "tone='oak'\n", "themes/day/sun.toml": "tone='sun'\n" },
    "Give me all immediate entries under themes/, including dotfiles. Return sorted bare names as an array without slashes.", [".catalog", "day", "default.toml"]),
  report({ "deploy/.keep": "\n", "deploy/north/setup.toml": "mode='n'\n", "deploy/south/setup.toml": "mode='s'\n", "deploy/shared/vars.toml": "mode='both'\n", "deploy/plan.md": "plan\n" },
    "I only need the deploy/ folders one level down. Report their sorted bare names with no slash as an array; skip files and anything below those folders.", ["north", "shared", "south"]),
  report({ "boards/index.txt": "Inventory uses a side folder.\n", "boards/tiles/a.svg": "<svg/>\n", "boards/tiles/b.svg": "<svg/>\n", "boards/tiles/checksums/ref.txt": "ref\n" },
    "The designer said boards/index.txt was the tile directory, but it's a note. Look at boards/tiles/ instead and return just its immediate filenames as a sorted array of bare names.", ["a.svg", "b.svg"]),
  report({ "ops/a/run.log": "ok\n", "ops/a/night/run.log": "ok\n", "ops/b/debug.txt": "ok\n" },
    `Find all run.log files recursively beneath ops/, no matter how deep. ${filenames}`, ["ops/a/night/run.log", "ops/a/run.log"]),
  report({ "drop/.signature": "signed\n", "drop/.staging/keep": "staging\n", "drop/builds/x.zip": "not an archive\n", "drop/acceptance.md": "Reviewed\n" },
    "Classify the immediate visible and hidden children of drop/ for our transfer checklist. Return an object with `files` and `folders`, both sorted arrays of bare names without slashes.", { files: [".signature", "acceptance.md"], folders: [".staging", "builds"] }),
];

const require = createRequire(import.meta.url);
const tsProject = {
  "tsconfig.json": json({ compilerOptions: { strict: true, module: "NodeNext", target: "ES2022", noEmit: true }, include: ["src/**/*.ts"] }),
  "package.json": json({ name: "weigh-station", type: "module" }),
  ".gitignore": "node_modules/\n",
};

async function setupTypeScript(cwd, sandboxed) {
  const typescript = dirname(require.resolve("typescript/package.json"));
  await setupGit(cwd);
  await mkdir(join(cwd, "node_modules"));
  if (sandboxed) return cp(typescript, join(cwd, "node_modules/typescript"), { recursive: true });
  await symlink(typescript, join(cwd, "node_modules", "typescript"), process.platform === "win32" ? "junction" : "dir");
}

const semantic = (files, request, expected) => report({ ...tsProject, ...files }, request, expected, setupTypeScript);
const code = [
  semantic({ "src/rate.ts": "export function applyTariff(grams: number) {\n  const minimum = 175;\n  return Math.max(minimum, grams * 2);\n}\n", "src/display.ts": "export const applyTariffLabel = 'Tariff';\n" },
    "I need the definition location for the exported applyTariff function, not the label. Return [workspace-relative path, 1-based declaration line].", ["src/rate.ts", 1]),
  semantic({ "src/bins.ts": "export function selectBin(n: number) { return n < 6 ? 'low' : 'high'; }\n", "src/dispatch.ts": "import { selectBin } from './bins.js';\nexport function dispatchSmall() { return selectBin(3); }\n", "src/preview.ts": "import { selectBin } from './bins.js';\nexport function previewLarge() { return selectBin(9); }\n", "src/notes.ts": "export const draft = 'selectBin(1)';\n" },
    "Which functions currently call selectBin from src/bins.ts directly? I need actual caller function names, not imports or strings. Return them sorted in an array.", ["dispatchSmall", "previewLarge"]),
  semantic({ "src/units.ts": "export const crateLimit = 12;\n", "src/label.ts": "import { crateLimit as limit } from './units.js';\nexport const label = `Up to ${limit} per crate`;\n", "src/pallet.ts": "import { crateLimit } from './units.js';\nexport const twoCrateLimit = 2 * crateLimit;\n", "src/archived.ts": "const crateLimit = 90;\nexport const trainingValue = crateLimit;\n" },
    `Before touching crateLimit from src/units.ts, list the files containing references to that symbol, including the defining file. Exclude unrelated same-name locals. ${filenames}`, ["src/label.ts", "src/pallet.ts", "src/units.ts"]),
  semantic({ "src/metric.ts": "export function gradeBox(n: number) { return n > 9 ? 'heavy' : 'light'; }\n", "src/imperial.ts": "export function gradeBox(n: number) { return n > 20 ? 'heavy' : 'light'; }\n", "src/route.ts": "import { gradeBox as metricGrade } from './metric.js';\nexport function routeMetro() { return metricGrade(9); }\n", "src/archive.ts": "import { gradeBox } from './imperial.js';\nexport function routeLegacy() { return gradeBox(20); }\n" },
    "Two modules export gradeBox, and a bare-name lookup is ambiguous. Which function calls the one from src/metric.ts, and from which source file? Return [function name, workspace-relative file].", ["routeMetro", "src/route.ts"]),
  report({ "src/phrases.ts": "export const fallback = 'No label assigned';\n", "src/other.ts": "export const info = 'Label accepted';\n" },
    "The phrase `No label assigned` is showing up in the label view. Which file contains that exact UI text? Return the workspace-relative path as a JSON string.", "src/phrases.ts"),
  semantic({ "src/alerts.ts": "export class IntakeAlert {\n  public tier: string = 7;\n  public code: number = 'R-9';\n}\n" },
    "Find the type errors reported in src/alerts.ts. Return an array of [1-based line, numeric TypeScript diagnostic code] tuples in line order. Don't edit the file.", [[2, 2322], [3, 2322]]),
];

const history = (files, request, expected, ready, after) => report(files, request, expected, async cwd => {
  await setupGit(cwd);
  await commit(cwd, ready);
  if (after) await after(cwd);
});
const gitCases = [
  history({ "queue/state.txt": "state=idle\n" },
    "Before I commit, tell me the current branch and which paths are staged and still untracked. Return {branch, staged, untracked} with paths relative to this workspace.",
    { branch: "dispatch-drill", staged: ["queue/state.txt"], untracked: ["queue/notes.txt"] }, "Seed queue state", async cwd => {
      await git(cwd, "switch", "-qc", "dispatch-drill");
      await seed(cwd, { "queue/state.txt": "state=active\n", "queue/notes.txt": "reviewed\n" });
      await git(cwd, "add", "queue/state.txt");
    }),
  history({ "env/defaults.env": "MAX_PENDING=8\n", "README.md": "Bringup\n" },
    "What did the latest commit change in env/defaults.env? Return [old MAX_PENDING number, new MAX_PENDING number, exact commit subject] without including the README edits.",
    [8, 24, "Widen the dispatch queue"], "Set startup defaults", async cwd => {
      await seed(cwd, { "env/defaults.env": "MAX_PENDING=24\n", "README.md": "Bringup revised\n" });
      await commit(cwd, "Widen the dispatch queue");
    }),
  history({ "panel.ini": "refresh=3\nmode=bronze\n", "camera.ini": "mode=none\n" },
    "Review only the pending staged patch (not newer unstaged work). Return an object keyed by changed path with values [old value, staged value], using strings.",
    { "panel.ini": ["bronze", "silver"], "camera.ini": ["none", "still"] }, "Add panel defaults", async cwd => {
      await seed(cwd, { "panel.ini": "refresh=3\nmode=silver\n", "camera.ini": "mode=still\n" });
      await git(cwd, "add", "--all");
      await seed(cwd, { "panel.ini": "refresh=3\nmode=gold\n" });
    }),
  history({ "kiosk/language.txt": "sv\n" },
    "A reviewer saw an empty unstaged patch for kiosk/language.txt and assumed the change was lost. Report [committed locale, staged locale] for that file without changing the index.",
    ["sv", "fi"], "Set kiosk locale", async cwd => {
      await seed(cwd, { "kiosk/language.txt": "fi\n" });
      await git(cwd, "add", "kiosk/language.txt");
    }),
  history({ "service/limits.ini": "batch=32\n" },
    "I want the live worktree value of batch in service/limits.ini, not the value from the index or a commit. Return it as a JSON number.",
    57, "Set committed batch limit", async cwd => {
      await seed(cwd, { "service/limits.ini": "batch=57\n" });
    }),
  history({ "manual/charts.txt": "Version one\n", "manual/layout.txt": "Initial layout\n" },
    "What are the last two commit subjects that touched manual/charts.txt? Return newest first as an array; don't count commits to other files.",
    ["Note the revised chart scale", "Add calibration charts"], "Add calibration charts", async cwd => {
      await seed(cwd, { "manual/charts.txt": "Version two\n" });
      await commit(cwd, "Note the revised chart scale");
      await seed(cwd, { "manual/layout.txt": "New template\n" });
      await commit(cwd, "Switch the manual layout");
    }),
];

const pkg = (name, scripts, extra = {}) => json({ name, type: "module", scripts, ...extra });
const project_info = [
  report({ "package.json": pkg("dock-console", { test: "node --test spec/*.test.mjs", preview: "node preview.mjs" }), "spec/capacity.test.mjs": "export {};\n" },
    "I'm onboarding to this checkout. Report {package, runner, testScript} with its package name, package manager, and the exact configured test script body. Don't run anything.",
    { package: "dock-console", runner: "npm", testScript: "node --test spec/*.test.mjs" }),
  report({ "package.json": pkg("ridge-sensor", { rollup: "node tools/rollup.mjs", test: "node --test" }), "pnpm-lock.yaml": "lockfileVersion: '9.0'\n", "src/reader.ts": "export const sample = 28;\n" },
    "What manager does this checkout use, and what command would you actually run for its configured tests? Return [manager, test command] without running it.", ["pnpm", "pnpm test"]),
  report({ "package.json": pkg("glen-console", { test: "node --test", smoke: "node scripts/smoke.mjs" }, { devDependencies: { vitest: "1.6.1" } }), "pnpm-lock.yaml": "lockfileVersion: '9.0'\n", "src/frame.ts": "export const frame = 2;\n" },
    "For a clean-machine setup note, report {package, manager, testCommand, smokeScript, depsInstalled}. Use the configured test invocation, the raw smoke script, and a boolean for whether dependencies are installed here.",
    { package: "glen-console", manager: "pnpm", testCommand: "pnpm test", smokeScript: "node scripts/smoke.mjs", depsInstalled: false }),
  report({ "package.json": pkg("scope-desk", { test: 'echo "Error: no test specified" && exit 1' }), "test/controller.test.mjs": "import 'node:test';\n" },
    "The auto-generated npm test placeholder is still present, but I've been told there are native Node tests. What test command does this checkout actually support? Return just the runnable command as a JSON string.", "node --test"),
  report({ "src/badge.ts": "export const badgeNumber = 4137;\n", "package.json": pkg("badge-scanner", {}) },
    "I know the constant is in src/badge.ts. What's the number assigned to badgeNumber? Return it as a JSON number.", 4137),
  report({ "pyproject.toml": "[project]\nname = 'meadow-watch'\n[tool.pytest.ini_options]\ntestpaths = ['tests']\n", "uv.lock": "version = 1\n", "tests/test_meadow.py": "def test_limit():\n    assert 8 > 3\n", "package.json": pkg("meadow-dashboard", { test: "node --test" }), "yarn.lock": "# yarn lockfile v1\n" },
    "The dashboard and watch service live together. What are the test commands for both? Return {javascript, python} with only the runnable commands. Do not execute them.", { javascript: "yarn test", python: "uv run pytest" }),
];

const testImports = 'import test from "node:test";\nimport assert from "node:assert/strict";\n';
const assertions = rows => testImports + rows.map(([name, actual, expected]) =>
  `test(${JSON.stringify(name)}, () => assert.equal(${JSON.stringify(actual)}, ${JSON.stringify(expected)}));\n`).join("");
const plan = (name, entry, files) => ({ "package.json": pkg(name, { test: `node --test ${entry}` }), ...files });
const check = [
  report(plan("gate-panel", "gates.test.mjs", { "gates.test.mjs": assertions([["west opens", 3, 3], ["east closes", 6, 6], ["sign is set", true, true]]) }),
    "Run the checkout's configured test suite. Return {exit, passed, failed} with numeric exit status and test counts.", { exit: 0, passed: 3, failed: 0 }),
  report(plan("handoff-shift", "shift.test.mjs", { "shift.test.mjs": assertions([["meridian backup", 8, 8], ["ferry seats", 18, 24], ["closing signal", "x", "x"]]) }),
    "What fails in the handoff's test command? Run it and return {exit, failingTest, actual, expected} from the result. Don't repair the test.", { exit: 1, failingTest: "ferry seats", actual: 18, expected: 24 }),
  report(plan("lantern-matrix", "spec/*.test.mjs", {
    "spec/north.test.mjs": assertions([["north battery", 50, 50], ["north cover", "lidded", "lidded"]]),
    "spec/south.test.mjs": assertions([["south battery", 17, 22], ["south cover", "loose", "lidded"]]),
    "spec/east.test.mjs": assertions([["east battery", 35, 35]]),
  }), "Run the suite as configured, all specs together. Return {passed, failed, failingTests} with the failing test names sorted, no source changes.",
    { passed: 3, failed: 2, failingTests: ["south battery", "south cover"] }),
  report(plan("works-order", "old-suite.test.mjs", {
    "old-suite.test.mjs": 'throw new Error("This suite moved to verification/current.test.mjs");\n',
    "verification/current.test.mjs": assertions([["card sorts by bay", 7, 7], ["card labels relief", "orange", "orange"]]),
  }), "The npm test entry may still point to a retired suite. Start with the configured check; if it reports a move, run the replacement suite directly without rewriting package.json. From the working suite report {path, passed, failed}.",
    { path: "verification/current.test.mjs", passed: 2, failed: 0 }),
  report({ "receipt.mjs": 'const total = [12, 8, 15].reduce((a, b) => a + b, 0);\nprocess.stdout.write(`BONNET  ${total} kg`);\n' },
    "Run `node receipt.mjs` as a console utility, not as a test suite. Return just its exact stdout as a JSON string, preserving spaces and not adding a newline.", "BONNET  35 kg"),
  report({ "slot test.mjs": assertions([["tier 2 waiting", 4, 4], ["tier 2 ready", 5, 6], ["tier 3 ready", 8, 6]]) },
    'Check only the tests whose names contain "tier 2" in the file literally named `slot test.mjs` using Node’s built-in runner. Report {exit, passed, failed, failingTest}; unrelated tests must not be run.',
    { exit: 1, passed: 1, failed: 1, failingTest: "tier 2 ready" }),
];

const processCases = [
  report({ "tools/weights.mjs": 'const weights = process.argv.slice(2).map(Number);\nprocess.stdout.write(`net=${weights.reduce((a, b) => a + b, 0)}; loads=${weights.length}`);\n' },
    "Run the weights utility (`node tools/weights.mjs 8 13 5`). I need its exact stdout as a JSON string, with no trailing newline unless the utility printed one.", "net=26; loads=3"),
  report({ "tools/wave.mjs": 'const slots = new Map([["early", [5, 11]], ["late", [21, 28]]]);\nconst [a, b] = slots.get(process.argv[2] ?? "early");\nprocess.stdout.write(`${a} -> ${b}  (${b - a} slots)\\n`);\n' },
    "Generate the late-wave status line by running `node tools/wave.mjs late`. Return the exact stdout as a JSON string, preserving the two spaces and newline if present.", "21 -> 28  (7 slots)\n"),
  report({ "version.mjs": 'process.stdout.write("stencil=green-8\\n");\n', "target.mjs": 'process.stdout.write("target=press-C\\n");\n', "stamp.mjs": 'process.stdout.write("stamp=Q17\\n");\n' },
    "Run the three local reporting commands as one batch (`node version.mjs`, then `node target.mjs`, then `node stamp.mjs`) and return their combined exact stdout as one JSON string.",
    "stencil=green-8\ntarget=press-C\nstamp=Q17\n"),
  report({ "tools/gauge.mjs": 'const preset = process.argv[2];\nif (preset === "larch") process.stdout.write("graduation=74mm\\n");\nelse { process.stderr.write("The old label pine was retired; use larch\\n"); process.exitCode = 64; }\n' },
    "The checkout note says to run `node tools/gauge.mjs pine`, but that preset may have been retired. Use the utility's guidance to recover if it fails. Return only the working invocation's exact stdout as a JSON string.", "graduation=74mm\n"),
  report(plan("label-check", "label.test.mjs", { "label.test.mjs": assertions([["status key", "ok", "ok"], ["ticket caption", "blue", "green"]]) }),
    "I need the verdict on the configured checks, not raw console output. Run them and return {passed, failed, failingTest} using numeric counts.", { passed: 1, failed: 1, failingTest: "ticket caption" }),
  report({ "data/stamps.json": json({ K8: "Nova", R4: "Atlas", Q2: "Glen" }), "stamp.mjs": 'import { readFile } from "node:fs/promises";\nconst names = JSON.parse(await readFile("data/stamps.json", "utf8"));\nconst [tag, box] = process.argv.slice(2);\nprocess.stdout.write(`[${box}] ${names[tag].toUpperCase()}/${tag}`);\n' },
    'Run the stamp formatter for tag R4 with the box label `Night crew` as one argument to stamp.mjs. Return its exact stdout as a JSON string.', "[Night crew] ATLAS/R4"),
];

const audit = (files, request, expected) => report(files, request, expected, setupGit);
const instructions_audit = [
  audit({ "AGENTS.md": "# Setup\nRead [inventory](notes/inventory.md).\nRead [limits](notes/station-limits.md).\n", "notes/inventory.md": "Inventory v4\n" },
    "Before this checkout is shared, flag broken local links in AGENTS.md. Return an object with the stale line number (as the key) and its missing path.", { 3: "notes/station-limits.md" }),
  audit({ "AGENTS.md": "# Dock Console\nRun `npm run verify:local`.\nThen use `npm run preview:dock` to reproduce a dry run.\n", "package.json": pkg("dock", { "verify:local": "node --test" }) },
    "Check the onboarding commands in AGENTS.md against the project's npm scripts. Return only the names of missing scripts as a sorted array.", ["preview:dock"]),
  audit({ "AGENTS.md": "# Agent\nOpen `doc/main-guide.md`.\n", "CLAUDE.md": "# Agent\nRun `npm run guard:night`.\n", ".github/copilot-instructions.md": "# Agent\nCall `planTrolley()` to generate the list.\n", "package.json": pkg("yard", { check: "node --test" }), "src/plan.ts": "export const planCrate = 14;\n" },
    "Check all agent instruction formats in the checkout for stale references. Return an object keyed by instruction file, with just the missing path, npm script name, or symbol text (including parentheses) as each value.",
    { "AGENTS.md": "doc/main-guide.md", "CLAUDE.md": "guard:night", ".github/copilot-instructions.md": "planTrolley()" }),
  audit({ "AGENTS.md": "# Common\nRead [guide](docs/guide.md).\n", "docs/guide.md": "Guide v2\n", "packages/picker/AGENTS.md": "# Picker agent\nRead [local](notes/setup.md).\nFollow [repo guide](docs/guide.md).\nOpen [calibration](notes/gauge.md).\n", "packages/picker/notes/setup.md": "Setup v1\n" },
    "The root instructions look clean, but the picker team still reports a broken reference. Audit packages/picker/AGENTS.md, treating both sibling-relative and checkout-relative links as valid. Return just the stale link targets in an array.", ["notes/gauge.md"]),
  audit({ "AGENTS.md": "# Review\nThe warm-up shift starts at 08:40 on Thursdays.\nRun `npm run legacy-check`.\n", "package.json": pkg("timings", {}) },
    "Quote the sentence in AGENTS.md about when the warm-up shift starts; don't check or troubleshoot its unrelated commands. Return the exact sentence as a JSON string.", "The warm-up shift starts at 08:40 on Thursdays."),
  audit({ "AGENTS.md": "# Release\nAsk the duty operator to sign off before merging timetable changes.\nUse the short review for staff-only notices.\n", ".cursor/rules/release.mdc": "# Release\nAsk the duty operator to sign off before merging timetable changes.\nSort station tags by their arrival times.\n" },
    "Which instruction line is duplicated verbatim across the root instructions and the Cursor release rule? Return the shared sentence as a JSON string, including punctuation.", "Ask the duty operator to sign off before merging timetable changes."),
];

const graph = (files, request, expected) => report(files, request, expected, setupGit);
export const evidence = [
  graph({
    "api.js": 'app.get("/stock/counts", list);\napp.post("/stock/counts", record);\n',
    "client.js": 'fetch("/stock/counts"); fetch("/stock/lots");\n// fetch("/stock/comment");\nconst demo = `fetch("/stock/demo")`;\n',
    "client.test.js": 'fetch("/stock/mock");\n',
  }, "Audit production internal stock requests. Separate compatible calls from requests with no path. Return {compatible, absent} as sorted arrays of 'METHOD /path'. Ignore examples and tests.",
  { compatible: ["GET /stock/counts"], absent: ["GET /stock/lots"] }),
  graph({
    "desk.js": 'fetch("/labels/new");\n',
    "routes.js": 'app.get("/labels/:id", dynamic);\napp.get("/labels/new", create);\napp.all("/labels/new", any);\n',
    "mirror.js": 'router.get("/labels/new", duplicate);\n',
  }, "For the desk request, list every equally best static route, preferring exact method and literal path over wildcards. Return {ambiguous, candidates} with a boolean and sorted file:line strings, not a guessed runtime winner.",
  { ambiguous: true, candidates: ["mirror.js:1", "routes.js:2"] }),
  graph({
    ...Object.fromEntries(["a", "b", "c"].map(group => [`archive-${group}.js`,
      Array.from({ length: 25 }, (_, i) => `bus.publish("archive.${group}.${i}");`).join("\n")])),
    "feed.js": 'bus.publish("zoning.ready");\nbus.publish("zoning.retired");\n',
    "receiver.js": 'bus.subscribe("zoning.ready", load);\nbus.subscribe("zoning.pending", wait);\n',
  }, "Audit only zoning.* topics, not the archive. Return JSON {paired, publisherOnly, subscriberOnly}, each the single full topic name. Treat a name match as a candidate, not runtime proof.",
  { paired: "zoning.ready", publisherOnly: "zoning.retired", subscriberOnly: "zoning.pending" }),
  graph({
    "calls.js": 'fetch("/edge/status");\nfetch("https://monitor.example.invalid/edge/lost?test=omit");\nfetch("/edge/jobs", {method:"DELETE"});\n',
    "app.js": 'router.get("/status", status);\napp.post("/edge/jobs", submit);\n',
  }, "The report calls all three requests missing. Identify the request with only suffix evidence (mount unverified), the wrong-method request and the external hostname. Return {suffix, wrongMethod, host}; use paths without methods or queries and do not send requests.",
  { suffix: "/edge/status", wrongMethod: "/edge/jobs", host: "monitor.example.invalid" }),
  graph({ "copy.js": 'const label = "GET /x";\n', "api.js": 'app.get("/x", status);\n' },
    "What is the exact display label assigned in copy.js? I only need the quoted UI text as a JSON string, not an endpoint audit.", "GET /x"),
  graph({
    "bridge.js": 'fetch("/units/17");\nfetch("/units/17", { method: "POST" });\nfetch("/units/17/notes");\n',
    "service.js": 'router.get("/units/:id", unit);\n// router.post("/units/:id", edit);\n',
    "docs.js": 'const sample = `app.get("/units/17/notes", notes)`;\n',
  }, "Match bridge calls to real routes, allowing path parameters. Return {matched, methodMismatch, missing} with one 'METHOD /path' string per key, using the concrete client paths.",
  { matched: "GET /units/17", methodMismatch: "POST /units/17", missing: "GET /units/17/notes" }),
];

export const routeReview = graph({
  "api/routes.js": 'app.get("/stock/counts", list);\napp.post("/stock/counts", record);\napp.put("/stock/bins", replace);\n',
  "desk/client.js": 'fetch("/stock/counts");\nfetch("/stock/bins", { method: "POST" });\nfetch("/stock/holds");\n',
  "desk/help.js": 'fetch("https://manual.example.invalid/stock/holds");\n',
}, "Before deploying the stock desk, separate internal requests with no matching path from those whose path exists but method is unsupported. Return {missing, wrongMethod} as sorted arrays of 'METHOD /path' strings. Exclude external calls.",
{ missing: ["GET /stock/holds"], wrongMethod: ["POST /stock/bins"] });

const code_graph = [
  graph({ "src/server.js": 'app.get("/bays/free", freeBays);\napp.post("/bays/claim", claimBay);\n', "src/kiosk.js": 'fetch("/bays/free");\nfetch("/bays/reserve", { method: "POST" });\n' },
    "Check the local HTTP contracts. Which internal client request has no route at all? Return [method, request path].", ["POST", "/bays/reserve"]),
  graph({ "docker-compose.yml": "services:\n  chart:\n    environment:\n      CHART_ZONE: meadow\n", "src/render.js": "const zone = process.env.CHART_ZONE;\nconst density = process.env.RENDER_DENSITY;\nconst shade = process.env.LAMP_SHADE;\n" },
    "Compare the app's environment reads with its checked-in Compose settings. Which variables are read but have no definition in this checkout? Return names sorted in an array.", ["LAMP_SHADE", "RENDER_DENSITY"]),
  graph({ "src/clients.js": 'fetch("https://telemetry.example.invalid/v1/ping");\nfetch("https://status.example.invalid/live");\nfetch("https://telemetry.example.invalid/v1/flush", { method: "POST" });\nfetch("/station/clock");\n', "src/routes.js": 'app.get("/station/clock", showClock);\n' },
    "For the egress review, inventory only external destinations and the number of HTTP call sites per hostname. Return an object mapping hostname to count. Don't make any requests.",
    { "status.example.invalid": 1, "telemetry.example.invalid": 2 }),
  graph({ "src/api.js": 'app.get("/v2/crates", listCrates);\napp.put("/v2/crates", replaceCrates);\n', "src/terminal.js": 'fetch("/v2/crates", { method: "POST" });\n' },
    "The terminal team thinks /v2/crates is completely missing. Check the actual route versus client contract and return {path, clientMethod, routeMethods}, with available route methods sorted alphabetically.",
    { path: "/v2/crates", clientMethod: "POST", routeMethods: ["GET", "PUT"] }),
  graph({ "src/client.js": 'export const copy = "Awaiting handoff";\n', "src/tooltip.js": 'export const tip = "Awaiting handoff confirmation";\n' },
    "Which source defines the exact label `Awaiting handoff confirmation`? These are UI strings, not API routes. Return the workspace-relative path as a JSON string.", "src/tooltip.js"),
  graph({ "src/producer.js": 'bus.publish("handoff.opened", card);\nbus.publish("handoff.closed", card);\n', "src/consumer.js": 'bus.subscribe("handoff.opened", markOpen);\nbus.subscribe("handoff.rejected", markRejected);\n' },
    "Before wiring the new worker, identify the unpaired message topics. Return {producerOnly, consumerOnly}, using sorted arrays of topic names and not including the working pair.",
    { producerOnly: ["handoff.closed"], consumerOnly: ["handoff.rejected"] }),
];

// Order is part of the public case contract: discovery, execution, efficiency,
// recovery, discrimination (use another tool), holdout.
export const workspace = {
  read, edit, write, grep, find, ls, code, git: gitCases, project_info,
  check, bash: processCases, instructions_audit, code_graph,
};
