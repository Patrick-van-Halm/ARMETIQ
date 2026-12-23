import { graphCase } from "./graph-import-cases.mjs";

// Keep each checkout small enough for a single unfiltered imports page.
function targets(files, request, expected) {
  return graphCase(files, `${request} Return the sorted array of checkout-relative resolved target paths. Exclude runtime guesses, comments and external references.`, expected);
}

export const languages = [
  targets({
    "game/project.godot": "[application]\nconfig/name=\"Board\"\n",
    "game/ui/board.gd": 'var score = preload("res://score.gd")\nvar external = load("res://../outside.gd")\n',
    "game/score.gd": "extends Node\n", "outside.gd": "", "game/ui/score.gd": "",
    "hud/main.luau": 'local fx = require("./fx")\n--[=[\nrequire("./old")\n]=]\n',
    "hud/fx/init.luau": "return {}\n", "hud/old.luau": "",
  }, "Before moving the two game clients, which local files do board.gd and main.luau directly load? Respect the Godot project root and Luau directory entry point.",
  ["game/score.gd", "hud/fx/init.luau"]),
  targets({
    "web/main.css": '@import url("print.css") print;\n@import "//cdn.example.invalid/vendor.css";\n',
    "web/print.css": "", "web/vendor.css": "",
    "web/main.scss": '@use "palette" as palette;\n@forward "layout";\n',
    "web/_palette.scss": "", "web/layout.scss": "", "web/_layout.scss": "",
    "native/app.cpp": '#include "local.hpp"\n#include <vendor.h>\n',
    "native/local.hpp": "", "native/vendor.h": "",
  }, "Inventory the unambiguous local inputs of the two stylesheets and C++ source. Don't choose between competing Sass partials or assume a system include uses a namesake file.",
  ["native/local.hpp", "web/_palette.scss", "web/print.css"]),
  targets({
    "deploy/default.nix": "let example = ''\nimport ./example.nix\n''; in import ./release\n",
    "deploy/example.nix": "{}", "deploy/release/default.nix": "{}",
    "deploy/run.sh": 'source "$(dirname -- "${BASH_SOURCE[0]}")/flags.sh"\nsource ./env.sh\n',
    "deploy/flags.sh": "", "deploy/env.sh": "",
    "deploy/check.exs": 'Code.require_file("rules.exs", __DIR__)\nCode.require_file("extra.exs")\n',
    "deploy/rules.exs": "", "deploy/extra.exs": "",
  }, "For this deployment bundle, list all statically anchored local loads from Nix, Bash and Elixir in one inventory. Do not assume a process working directory.",
  ["deploy/flags.sh", "deploy/release/default.nix", "deploy/rules.exs"]),
  graphCase({
    "bridge.go": 'package bridge\nimport "example.test/core"\n', "core/main.go": "package core\n",
    "main.erl": '-include("types.hrl").\n', "types.hrl": "",
    "chip.sv": '`include "pins.svh"\n', "pins.svh": "",
    "Report.lean": "import Mathlib\n",
  }, "The import scanner didn't resolve a single file edge. Which source files nevertheless have unresolved import observations, and which of the four entry points has no static import scanner? Return {observed, unsupported} as sorted arrays of entry filenames. Only consider bridge.go, main.erl, chip.sv and Report.lean.",
  { observed: ["bridge.go", "chip.sv", "main.erl"], unsupported: ["Report.lean"] }),
  graphCase({
    "example.jl": 'include("rates.jl")\n', "rates.jl": "rate = 3\n",
    "rates.csv": "day,rate\nMonday,19\nTuesday,23\n",
  }, "What rate does rates.csv list for Tuesday? Give the JSON number, not a value from the Julia program.", 23),
  targets({
    "audit/calc.jl": 'include("rates.jl")\n#= ignore\ninclude("old.jl")\n=#\n', "audit/rates.jl": "", "audit/old.jl": "",
    "audit/types.pyi": "from . import receipt\n", "audit/receipt.pyi": "",
    "audit/Fee.sol": 'import {Tax} from "./Tax.sol";\nimport "Oracle.sol";\n', "audit/Tax.sol": "", "audit/Oracle.sol": "",
    "audit/check.cr": 'require "./ledger"\nrequire "remote"\n', "audit/ledger.cr": "", "audit/remote.cr": "",
  }, "For the audit archive, inventory the files directly included by calc.jl, types.pyi, Fee.sol and check.cr. Only include unambiguous local file references, not bare module searches.",
  ["audit/Tax.sol", "audit/ledger.cr", "audit/rates.jl", "audit/receipt.pyi"]),
];
