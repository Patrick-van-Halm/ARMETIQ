import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setWorkspacePathGuard } from "../src-tauri/src/code-navigation.js";
import { uiImportEdges } from "../src-tauri/src/graph-import-resolver.js";
import { buildImportGraph, fileGraph, walkImportGraph } from "../src-tauri/src/graph-imports.js";
import { importHits } from "../src-tauri/src/graph-import-scan.js";

const result = (cwd, input) => fileGraph(cwd, { project: "fixture", section: "imports", ...input });

async function checkout(t, sources) {
  const root = await mkdtemp(join(tmpdir(), "graph-imports-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const cwd = join(root, "checkout");
  await mkdir(cwd);
  execFileSync("git", ["init", "-q"], { cwd });
  for (const [file, text] of Object.entries(sources)) {
    const path = join(cwd, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  return { cwd, root };
}

const destinations = (response) => response.findings.map(({ text }) => /^fixture: (in|out) (\S+) \((\d+) hop/.exec(text)?.slice(1));

test("lists located file imports and uses directional shortest witnesses, without package or unresolved hops", async (t) => {
  const { cwd } = await checkout(t, {
    "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
    "src/A.ts": [
      'import type { B } from "@/B";',
      'export { C } from "./C";',
      'void import("./C"); void import("./C"); void import(userPath);',
      'import "external-package";',
      'import "../dist/generated.js";',
      '/*',
      'import "./X";',
      '*/',
    ].join("\n"),
    "src/B.ts": 'import "./D.js";',
    "src/C.ts": 'import "./D";',
    "src/D.ts": 'import "./A";',
    "src/X.ts": 'import "./C";',
    "dist/generated.js": 'import "../src/A";',
  });
  assert.deepEqual(destinations(await result(cwd, { section: "impact", path: "src/B.ts", direction: "both" })), [
    ["in", "src/A.ts", "1"], ["out", "src/D.ts", "1"], ["in", "src/D.ts", "2"], ["out", "src/A.ts", "2"],
  ]);
  const out = await result(cwd, { section: "impact", path: "src/A.ts", direction: "out" });
  assert.deepEqual(destinations(out), [["out", "src/B.ts", "1"], ["out", "src/C.ts", "1"], ["out", "src/D.ts", "2"]]);
  assert.match(out.findings[2].text, /src\/A\.ts:1:1 → src\/B\.ts.*\| src\/B\.ts:1:1 → src\/D\.ts/);
  const imports = (await result(cwd, { path: "src/A.ts", direction: "out" })).findings.map(({ text }) => text).join("\n");
  assert.match(imports, /src\/A\.ts:1:1 → src\/B\.ts \(import, type-only; resolved file\)/);
  assert.match(imports, /src\/A\.ts:2:1 → src\/C\.ts \(re-export; resolved file\)/);
  assert.equal((imports.match(/dynamic import; resolved file/g) ?? []).length, 2);
  assert.match(imports, /unresolved dynamic import: Nonliteral/);
  assert.doesNotMatch(imports, /external-package|userPath|dist\/generated|src\/X/);
  assert.equal((await result(cwd, { path: "dist/generated.js" })).isError, true);

  await writeFile(join(cwd, "src", "X.ts"), 'import "./A";');
  assert.deepEqual(destinations(await result(cwd, { section: "impact", path: "src/A.ts", depth: 1 })), [
    ["in", "src/D.ts", "1"], ["in", "src/X.ts", "1"],
  ]);
});

test("follows explicit local includes without treating compiler configuration as a file edge", async (t) => {
  const { cwd } = await checkout(t, {
    "native/main.cpp": '#include "local.h"\n#include <local.h>\n#include MY_HEADER',
    "native/local.h": '#include "nested/value.hpp"',
    "native/nested/value.hpp": "",
    "native/other.sv": '`include "local.h"',
    "native/unknown.java": "import app.Main;",
  });
  const direct = await result(cwd, { path: "native/main.cpp", direction: "out" });
  assert.deepEqual(direct.findings.map(({ text }) => text), [
    "fixture: native/main.cpp:2:1 — unresolved include: System or computed include; no checkout file identity",
    "fixture: native/main.cpp:3:1 — unresolved include: System or computed include; no checkout file identity",
    "fixture: native/main.cpp:1:1 → native/local.h (include; resolved file)",
  ]);
  const impact = await result(cwd, { section: "impact", path: "native/nested/value.hpp" });
  assert.deepEqual(destinations(impact), [["in", "native/local.h", "1"], ["in", "native/main.cpp", "2"]]);
  assert.match(impact.diagnostics.join(" "), /fallback unavailable for: java/);
  assert.match(impact.diagnostics.join(" "), /unresolved package\/compiler imports only for: systemverilog/);
  assert.match((await result(cwd, { path: "native/other.sv" })).findings[0].text, /Compiler include paths determine the file/);
});

test("uses language-specific literal paths and no edges for comments, strings, or competing file candidates", () => {
  const cases = [
    ["src/main.dart", ["export 'lib.dart' show Foo;", "import 'package:app/lib.dart';", "import 'lib.dart' if (dart.library.io) 'alt.dart';"], "src/lib.dart"],
    ["src/main.sol", ['import {Foo as Bar} from "./Foo.sol";', 'import "Foo.sol";'], "src/Foo.sol"],
    ["src/main.zig", ['const a = @import("lib.zig");', 'const b = @import("my_named_module");'], "src/lib.zig"],
    ["src/style.css", ['@import url("screen.css") screen;', '@import "https://example.test/remote.css";'], "src/screen.css"],
    ["src/style.scss", ['@use "theme" as theme;', '@forward "conflict";'], "src/_theme.scss"],
    ["src/main.rb", ["require_relative 'lib'", "=begin", "require_relative 'false'", "=end", "require 'lib'"], "src/lib.rb"],
    ["src/main.php", ["require __DIR__ . '/false.php';", "<?php require __DIR__ . '/lib.php';", "include 'lib.php';"], "src/lib.php"],
    ["src/default.nix", ["let doc = ''", "import ./false.nix", "''; in import ./component"], "src/component/default.nix"],
    ["src/main.nf", ["include { FASTQC } from './modules/fastqc'"], "src/modules/fastqc/main.nf"],
    ["game/src/main.gd", ['var x = preload("res://lib.gd")', 'var y = preload("res://../shared.gd")'], "game/lib.gd"],
    ["src/main.qml", ['import "lib.js" as Lib', 'import QtQuick 2.15'], "src/lib.js"],
    ["src/main.jl", ['include("lib.jl")', '#= #=', '=#', 'include("false.jl")', '=#', 'using Lib'], "src/lib.jl"],
    ["src/main.luau", ['local lib = require("./lib")', '--[=[', 'require("./false")', ']=]', 'require("@config/lib")'], "src/lib/init.luau"],
    ["src/types.pyi", ["from . import support", "from . import absent"], "src/support.pyi"],
    ["src/main.cr", ['require "./lib"', 'require "lib"'], "src/lib.cr"],
    ["src/main.exs", ['Code.require_file("lib.exs", __DIR__)', 'Code.require_file("lib.exs")'], "src/lib.exs"],
    ["src/main.ps1", ['. "$PSScriptRoot\\lib.ps1"', '. "./lib.ps1"'], "src/lib.ps1"],
    ["src/main.sh", ['source "$(dirname -- "${BASH_SOURCE[0]}")/lib.sh"', 'source ./lib.sh'], "src/lib.sh"],
  ];
  const files = cases.flatMap(([source, , target]) => [source, target]);
  const extra = ["src/conflict.scss", "src/_conflict.scss", "src/false.rb", "src/false.php", "src/false.nix", "src/false.jl", "src/false.luau", "game/project.godot", "shared.gd"];
  const hits = cases.flatMap(([source, rows]) => importHits(source, rows.join("\n")));
  const result = buildImportGraph([...files, ...extra], hits);
  assert.deepEqual(result.edges.map(({ source, target }) => [source, target]),
    cases.map(([source, , target]) => [source, target]).sort((a, b) => a[0] < b[0] ? -1 : 1));
  assert.equal(result.unresolved.length, 17);
  assert.match(result.unresolved.find(({ source }) => source === "src/style.scss")?.reason, /no unique target/);
});

test("Python examples inside triple quotes are not imports in full or sparse scans", () => {
  const lines = [
    'r"""Usage:', 'from . import fake', 'some more documentation', '"""',
    "example = '''", 'import ghost', "'''", '# """', 'from . import real',
  ];
  for (const ext of ["py", "pyi"]) {
    const file = `sample.${ext}`;
    const files = new Set([file, `fake.${ext}`, `ghost.${ext}`, `real.${ext}`]);
    const graph = buildImportGraph(files, importHits(file, lines.join("\r\n")));
    assert.deepEqual(graph.edges.map(edge => [edge.line, edge.target]), [[9, `real.${ext}`]]);
    assert.deepEqual(graph.unresolved, []);
    const imports = lines.flatMap((text, i) => i === 2 ? [] : [{ file, text, line: i + 1 }]);
    assert.deepEqual(uiImportEdges({ imports }, files), [{ source: file, target: `real.${ext}` }]);
  }
});

test("native sparse rows use the shared resolver without treating omitted lines as syntax", () => {
  const imports = [
    ["main.luau", 20, 'local lib = require("./lib")'],
    ["main.luau", 2, "--[=["],
    ["main.luau", 5, 'require("./false")'],
    ["main.luau", 10, "]=]"],
    ["main.c", 1, "// comment \\"],
    ["main.c", 2, '#include "false.h"'],
    ["main.c", 4, "// comment \\"],
    ["main.c", 6, '#include "real.h"'],
    ["main.c", 9, "/*".padEnd(600)],
    ["main.c", 10, '#include "maybe.h"'],
    ["main.php", 2, "<?php"],
    ["main.php", 8, "require __DIR__ . '/lib.php';"],
    ["main.php", 10, "?>"],
    ["main.php", 14, "require __DIR__ . '/false.php';"],
    ["types.pyi", 2, "from . import support"],
  ].map(([file, line, text]) => ({ file, line, text }));
  const files = new Set([
    ...imports.map(({ file }) => file), "lib/init.luau", "false.luau", "real.h", "false.h", "maybe.h",
    "lib.php", "false.php", "support.pyi",
  ]);
  assert.deepEqual(uiImportEdges({ label: "fixture", imports }, files), [
    { source: "main.luau", target: "lib/init.luau" },
    { source: "main.c", target: "real.h" },
    { source: "main.php", target: "lib.php" },
    { source: "types.pyi", target: "support.pyi" },
  ]);
});

test("reports exclusions, partial and unavailable scans, and cancels in-flight Git work", async (t) => {
  const { cwd, root } = await checkout(t, {
    ".gitignore": "ignored.js\n",
    "ignored.js": "",
    "readme.md": "",
    "main.js": 'import "./escape/hidden.js";',
    "escape/hidden.js": 'import "../main.js";',
  });
  execFileSync("git", ["add", "--", "escape/hidden.js"], { cwd });
  await mkdir(join(root, "external"));
  await writeFile(join(root, "external", "hidden.js"), 'import "../main.js";');
  await rm(join(cwd, "escape"), { recursive: true });
  await symlink(join(root, "external"), join(cwd, "escape"), "junction");
  await writeFile(join(cwd, "large.js"), " ".repeat(513 * 1024));
  const scan = await result(cwd, {});
  assert.match(scan.diagnostics.join(" "), /partial.*large or binary/);
  assert.equal(scan.findings.length, 1);
  assert.match(scan.findings[0].text, /main\.js.*unresolved/);
  assert.match((await result(cwd, { path: "ignored.js" })).diagnostics.join(" "), /excluded/);
  assert.match((await result(cwd, { path: "readme.md" })).diagnostics.join(" "), /Unsupported/);
  assert.match((await result(cwd, { path: "missing.js" })).diagnostics.join(" "), /existence unconfirmed/);
  assert.equal((await result(root, {})).isError, true);
  const controller = new AbortController();
  const running = fileGraph(cwd, { project: "fixture", section: "imports" }, controller.signal);
  setImmediate(() => controller.abort());
  await assert.rejects(running, { name: "AbortError" });
});

test("excludes restricted nested checkout files before scanning, even without pathspec hints", async (t) => {
  const { cwd } = await checkout(t, {
    "main.js": 'import "./nested/private.js";',
    "nested/private.js": 'import "../main.js";',
  });
  const denied = new Set([cwd, await realpath(cwd)].map((root) => join(root, "nested", "private.js")));
  setWorkspacePathGuard((path) => denied.has(path) ? "Restricted checkout" : undefined);
  try {
    const scan = await result(cwd, {});
    assert.deepEqual(scan.diagnostics, []);
    assert.deepEqual(scan.findings.map(({ text }) => text), [
      "fixture: main.js:1:1 — unresolved import: No eligible file resolved",
    ]);
    const direct = await result(cwd, { path: "nested/private.js" });
    assert.equal(direct.isError, true);
    assert.deepEqual(direct.diagnostics, ["File excluded from import scans."]);
  } finally {
    setWorkspacePathGuard(undefined);
  }
});

test("shares traversal limits across directions and distinguishes node and edge cutoffs", () => {
  const files = ["root.js", ...Array.from({ length: 600 }, (_, i) => `f${i}.js`)];
  const hits = files.slice(1).flatMap((file, i) => i % 2
    ? importHits(file, 'import "./root.js";')
    : [{ file: "root.js", line: i + 1, text: `import "./${file}";` }]);
  const graph = buildImportGraph(files, hits);
  const directions = ["in", "out"].map((direction) => ({ direction, seed: "root.js", graph }));
  const star = walkImportGraph(directions, 1);
  assert.equal(star.paths.filter(({ job }) => job === 0).length, 249);
  assert.equal(star.paths.filter(({ job }) => job === 1).length, 249);
  assert.match(star.diagnostics.join(" "), /500 visited files/);

  const denseFiles = files.slice(0, 50);
  const dense = buildImportGraph(denseFiles, denseFiles.flatMap((source) =>
    importHits(source, denseFiles.map((target) => `import "./${target}";`).join("\n"))));
  const traversal = walkImportGraph([{ graph: dense, seed: "root.js", direction: "out" }], 2);
  assert.equal(traversal.paths.length, 49);
  assert.match(traversal.diagnostics.join(" "), /2000 examined edges/);
});
