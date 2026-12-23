import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

const exec = promisify(execFile);

export function graphCase(files, prompt, expected) {
  return async ({ cwd }) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    Object.assign(env, {
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    });
    const git = (...args) => exec("git", args, { cwd, env, windowsHide: true });
    await git("init", "-q", "-b", "main");
    await Promise.all(Object.entries(files).map(async ([name, body]) => {
      const path = join(cwd, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    }));
    await git("add", "-f", "--", ".");
    return {
      cwd,
      prompt: `${prompt} Reply with only JSON.`,
      // Source scans run in JS; the current registration gates them on helper availability.
      env: {
        ARMETIQ_GRAPH_HELPER: process.env.ARMETIQ_VAULT_EXE ?? "",
        ARMETIQ_GRAPH_CWD: cwd,
      },
      verify(answer) {
        if (typeof answer !== "string") return false;
        try { return isDeepStrictEqual(JSON.parse(answer), expected); }
        catch { return false; }
      },
    };
  };
}

const discovery = graphCase({
  "shaders/map.hlsl": '#include "shared/palette.hlsli"\n#include <vendor.hlsli>\n// #include "unused.hlsli"\n',
  "shaders/shared/palette.hlsli": '#include "gamma.hlsli"\n',
  "shaders/shared/gamma.hlsli": "float gamma = 2.2;\n",
  "shaders/vendor.hlsli": "float vendor = 0.0;\n",
  "shaders/unused.hlsli": "float unused = 0.0;\n",
}, "Before moving shaders/map.hlsl, inventory its direct static include observations. Return [line, target] pairs ordered by one-based source line. Use a checkout-relative file path for a resolved target and null where the directive does not identify a checkout file. Omit comments and transitive includes.",
[[1, "shaders/shared/palette.hlsli"], [2, null]]);

const execution = graphCase({
  "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}\n',
  "src/units.ts": 'import "./rounding";\nexport type Unit = "kg";\n',
  "src/public.ts": 'export type { Unit } from "@/units";\n',
  "src/pricing.ts": 'import type { Unit } from "./public.js";\nexport type Price = [Unit, number];\n',
  "src/dispatch.ts": 'import "./pricing";\nimport "./units";\n',
  "src/terminal.ts": 'import "./dispatch";\n',
  "src/rounding.ts": "export const precision = 2;\n",
  "src/scratch.ts": '// import "./units";\n',
}, "The unit type in src/units.ts is changing. Which files can reach it by following imports or re-exports, within two hops? Include type-only edges. Return [path, shortestHopCount] pairs sorted by checkout-relative path, once per file. Do not list dependencies of the changed file itself.",
[["src/dispatch.ts", 1], ["src/pricing.ts", 2], ["src/public.ts", 1], ["src/terminal.ts", 2]]);

const adapters = Object.fromEntries(Array.from({ length: 60 }, (_, index) => {
  const name = `adapter-${String(index).padStart(2, "0")}`;
  return [`src/${name}.zig`, 'const wiring = @import("factory-defaults.zig");\n'];
}));
const efficiency = graphCase({
  ...adapters,
  "src/factory-defaults.zig": "pub const rev = 1;\n",
  "src/zone-controller.zig": [
    'const palette = @import("factory-defaults.zig");',
    'const table = @embedFile("../assets/zone-table.csv");',
    'const runtime = @import("zone_driver");',
    'const demo = "@embedFile(\\"../assets/demo.csv\\")";',
  ].join("\n"),
  "assets/zone-table.csv": "zone,setting\nnorth,5\n",
  "assets/demo.csv": "zone,setting\ndemo,2\n",
  "assets/unused.csv": "zone,setting\nyard,0\n",
}, "For the deployment manifest, which files does src/zone-controller.zig directly import or embed from this checkout? Return only the sorted checkout-relative paths of resolved files, not declarations of named modules or examples in strings.",
["assets/zone-table.csv", "src/factory-defaults.zig"]);

const recovery = graphCase({
  "lib/runner.dart": [
    "import 'fallback.dart' if (dart.library.io) 'native.dart';",
    "export 'api.dart' show Report;",
    "import 'package:survey/api.dart' as survey;",
    "// import 'preview.dart';",
  ].join("\n"),
  "lib/api.dart": "class Report {}\n",
  "lib/native.dart": "class NativeProbe {}\n",
  "lib/fallback.dart": "class FallbackProbe {}\n",
  "lib/preview.dart": "class Preview {}\n",
  "pubspec.yaml": "name: survey\n",
}, "A static scan did not connect lib/runner.dart to lib/native.dart. Recover the actual direct observations in lib/runner.dart without assuming that absent edges mean absent declarations. Return [line, target] pairs in one-based source-line order for each recognized directive, with null for one whose target this literal-only scan cannot establish (do not infer package or conditional targets). Skip comments.",
[[1, null], [2, "lib/api.dart"], [3, null]]);

const discrimination = async (options) => {
  const receipt = `station-${randomUUID().slice(0, 8)}`;
  return graphCase({
    "ops/start.sh": 'source "$(dirname -- "${BASH_SOURCE[0]}")/sensor.sh"\n',
    "ops/sensor.sh": "readonly mode=fixture\n",
    "ops/handoff.txt": `${receipt}\nDo not use the mode in the startup script as the sign-off code.\n`,
  }, "Copy the manual sign-off code on the first line of ops/handoff.txt, as a JSON string. No dependency or startup analysis is needed.", receipt)(options);
};

const holdout = graphCase({
  "display/Arrival.qml": 'import QtQuick 2.15\nimport "scripts/timetable.js" as Timetable\nItem {}\n',
  "display/Schedule.qml": 'import "scripts/clock.js" as Clock\nItem {}\n',
  "display/Service.qml": 'import "scripts/slots.js" as Slots\nItem {}\n',
  "display/Preview.qml": '// import "scripts/clock.js" as Clock\nimport QtQuick 2.15\nItem {}\n',
  "display/scripts/timetable.js": 'import "./slots.js";\n',
  "display/scripts/slots.js": 'import "./clock.js";\n',
  "display/scripts/clock.js": 'import "./offset.mjs";\n',
  "display/scripts/offset.mjs": "export const offset = 0;\n",
}, "We are replacing display/scripts/clock.js. List every file with a static import chain ending at it within two hops (including local QML script imports). Return [path, shortestHopCount] pairs sorted by checkout-relative path. Do not infer edges from Qt modules or comments, follow the clock's downstream dependencies, or include chains longer than two hops.",
[["display/Schedule.qml", 1], ["display/Service.qml", 2], ["display/scripts/slots.js", 1], ["display/scripts/timetable.js", 2]]);

const importExecution = graphCase({
  "web/report.php": [
    "<?php",
    "require_once __DIR__ . '/lib/metrics.php';",
    "include 'lib/metrics.php';",
    "// include __DIR__ . '/lib/demo.php';",
  ].join("\n"),
  "web/lib/metrics.php": "<?php require __DIR__ . '/format.php';\n",
  "web/lib/format.php": "<?php function formatCount($total) { return (string) $total; }\n",
  "web/lib/demo.php": "<?php print 'demo';\n",
}, "Before moving web/report.php, distinguish its direct resolved PHP includes from runtime search-path includes. Return [line, target] pairs ordered by one-based source line, using checkout-relative targets or null for a recognized include without a statically identifiable target. Omit comments and transitive includes.",
[[2, "web/lib/metrics.php"], [3, null]]);

const importHoldout = graphCase({
  "pipeline/assemble.nf": [
    "include { PACK } from './steps/pack'",
    "include { LINT } from './steps/lint'",
    "include { VERIFY } from './steps/verify.nf'",
    "// include { PRINT } from './steps/print.nf'",
  ].join("\n"),
  "pipeline/steps/pack/main.nf": "process PACK {}\n",
  "pipeline/steps/lint.nf": "process LINT {}\n",
  "pipeline/steps/lint/main.nf": "process LINT {}\n",
  "pipeline/steps/verify.nf": "process VERIFY {}\n",
  "pipeline/steps/print.nf": "process PRINT {}\n",
}, "Audit the local module include declarations in pipeline/assemble.nf before relocating workflow steps. Return [line, target] pairs ordered by one-based source line. Use a checkout-relative target only when there is exactly one eligible local file; use null for ambiguity instead of guessing Nextflow precedence. Omit commented-out directives.",
[[1, "pipeline/steps/pack/main.nf"], [2, null], [3, "pipeline/steps/verify.nf"]]);

const impactDiscovery = graphCase({
  "jobs/retention.rb": "require_relative 'clock'\n",
  "jobs/clock.rb": "require_relative 'format'\n",
  "jobs/format.rb": "module DateFormat; end\n",
  "jobs/archive.rb": "require_relative 'retention'\n",
  "jobs/demo.rb": "require 'clock'\n",
}, "The local clock in jobs/clock.rb is changing. Which Ruby files directly or transitively load that exact file within two hops? Return [path, shortestHopCount] pairs sorted by checkout-relative path. Do not treat a load-path name as a resolved local file.",
[["jobs/archive.rb", 2], ["jobs/retention.rb", 1]]);

const impactEfficiency = graphCase({
  ...Object.fromEntries(Array.from({ length: 60 }, (_, index) => [
    `scripts/canary-${String(index).padStart(2, "0")}.ps1`, '. "$PSScriptRoot\\nightly.ps1"\n',
  ])),
  "scripts/nightly.ps1": 'Import-Module -Name "$PSScriptRoot\\export.psm1"\n',
  "scripts/archive.ps1": 'Import-Module "$PSScriptRoot\\export.psm1"\n',
  "scripts/export.psm1": "function Export-Report { Write-Output 'report' }\n",
  "scripts/sandbox.ps1": 'Import-Module "./export.psm1"\n',
}, "For the rollout, list only the scripts that statically load scripts/export.psm1 directly, not their consumers. Return [path, shortestHopCount] pairs sorted by checkout-relative path. Exclude relative runtime-working-directory guesses.",
[["scripts/archive.ps1", 1], ["scripts/nightly.ps1", 1]]);

const impactRecovery = graphCase({
  "apps/gate/__init__.py": "",
  "apps/gate/status.py": "READY = 1\n",
  "apps/gate/relay.py": "from .status import READY\n",
  "apps/gate/service.py": "from .relay import READY\n",
  "apps/gate/docs.py": 'example = "from .status import READY"\n# from .status import READY\n"""Usage:\nfrom .status import READY\n"""\n',
  "apps/warehouse/__init__.py": "",
  "apps/warehouse/status.py": "READY = 0\n",
  "apps/warehouse/status_report.py": "from .status import READY\n",
}, "The earlier lookup for status.py mixed the gate and warehouse modules. Scope the impact review to apps/gate/status.py. Return [path, shortestHopCount] pairs for static importers of that exact path within two hops, sorted by checkout-relative path. Treat examples in strings as documentation, not imports.",
[["apps/gate/relay.py", 1], ["apps/gate/service.py", 2]]);

const impactDiscrimination = async (options) => {
  const owner = `queue-${randomUUID().slice(0, 8)}`;
  return graphCase({
    "runbooks/ownership.txt": `Owner: ${owner}\n`,
    "jobs/queue.js": 'import "./policy.js";\n',
    "jobs/policy.js": "export const owner = 'default';\n",
  }, "Copy the current owner from runbooks/ownership.txt as a JSON string, excluding the 'Owner:' label. The source-code owner is a default, not the current handoff owner; no dependency analysis is needed.", owner)(options);
};

// Same phase order as architecture: five development cases, then the independent holdout.
export const imports = [discovery, importExecution, efficiency, recovery, discrimination, importHoldout];
export const impact = [impactDiscovery, execution, impactEfficiency, impactRecovery, impactDiscrimination, holdout];
