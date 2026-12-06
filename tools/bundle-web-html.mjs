import { build } from "esbuild";

// Pi loads the bundled adapter from a temporary directory, outside node_modules.
await build({
  entryPoints: ["src-tauri/src/web-html.js"],
  outfile: process.argv[2],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  minify: true,
  legalComments: "eof",
});
