import assert from "node:assert/strict";
import { test } from "node:test";
import { codeImports } from "./code-graph-imports.ts";

function scan(sources, targets) {
  const files = new Set([...Object.keys(sources), ...targets]);
  const imports = Object.entries(sources).flatMap(([file, lines]) =>
    lines.map((text, index) => ({ file, line: index + 1, text })),
  );
  return codeImports({ imports, label: "test" }, files);
}

const edge = (source, target) => ({ source, target });

test("resolves Rust grouped paths and literal JS includes without crossing crate or repository roots", () => {
  const source = "code/src/render/ui.rs";
  const imports = scan(
    {
      [source]: [
        "pub(crate) use crate::{api::{self, Client}, bridge::net as io, external::x};",
        "use super::{self, view::{",
        "    View,",
        "}, assets::*};",
        "use super::super::super::other;",
        'let script = include_str!("../page.js");',
        'let config = include_str!("../settings.json");',
        'let absolute = include_str!("/page.js");',
        'let traversal = include_str!("../../../../outside.js");',
        '// let fake = include_str!("../fake.js");',
        'let raw = r#" unfinished',
        'use crate::other; include_str!("../fake.js");',
        '"#;',
        'let docs = include_str!(concat!("../fake.js"));',
      ],
    },
    [
      "code/src/lib.rs",
      "code/src/api.rs",
      "code/src/bridge/net/mod.rs",
      "code/src/render.rs",
      "code/src/render/view.rs",
      "code/src/render/assets/mod.rs",
      "code/src/other.rs",
      "code/src/page.js",
      "code/src/settings.json",
      "code/src/fake.js",
      "other.rs",
      "page.js",
      "code/src/render/page.js",
      "outside.js",
    ],
  );
  assert.deepEqual(imports, [
    edge(source, "code/src/api.rs"),
    edge(source, "code/src/bridge/net/mod.rs"),
    edge(source, "code/src/render.rs"),
    edge(source, "code/src/render/view.rs"),
    edge(source, "code/src/render/assets/mod.rs"),
    edge(source, "code/src/page.js"),
  ]);
});

test("links multiline JS imports and distinguishes whole-statement type edges from runtime imports", () => {
  const source = "entry.ts";
  const imports = scan(
    {
      [source]: [
        "const load = () => import(",
        "  // bundle location",
        "  './lazy.js',",
        ");",
        "export type { Model } from './model';",
        "import type { Shared } from './shared';",
        "import './shared';",
        "import type from './binding';",
        "import {",
        ...Array.from({ length: 10 }, (_, i) => `  type Mixed${i},`),
        "  value,",
        "} from './mixed';",
        "obj . import('./fake');",
        "const s = \"require('./fake')\";",
        "const regex = /import('.\\/fake')/;",
        "const template = `",
        "import('./fake')",
        "`;",
        "/* notes",
        "import('./fake')",
        "*/",
        "import('./fake' + suffix);",
        "const ent = import(",
        "  './fake' + suffix,",
        ");",
      ],
    },
    ["lazy.ts", "model.ts", "shared.ts", "binding.ts", "mixed.ts", "fake.ts"],
  );
  assert.deepEqual(imports, [
    edge(source, "lazy.ts"),
    { ...edge(source, "model.ts"), typeOnly: true },
    edge(source, "shared.ts"),
    edge(source, "shared.ts"),
    edge(source, "binding.ts"),
    edge(source, "mixed.ts"),
  ]);
});
