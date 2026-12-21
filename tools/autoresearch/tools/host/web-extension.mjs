import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const desktop = fileURLToPath(new URL("./desktop-transport.mjs", import.meta.url));

export async function registerWeb({ root, extensionsDir }) {
  const outfile = join(root, "workspace-web-tools.mjs");
  const source = join(extensionsDir, "web-tools.js");
  // Keep the production tool registration/validation. Cut off the two I/O seams before
  // loading it, even if a model omits render=true or tries a different desktop command.
  await build({
    absWorkingDir: fileURLToPath(new URL("../../../..", import.meta.url)),
    entryPoints: [source],
    outfile,
    bundle: true,
    external: ["typebox"],
    format: "esm",
    platform: "node",
    define: { fetch: "workspaceFetch" },
    banner: { js: 'const workspaceFetch = () => { throw new Error("Network fetch is unavailable for this workspace."); };' },
    plugins: [{
      name: "isolated-host-transports",
      setup(build) {
        build.onResolve({ filter: /^\.\/agent-desktop\.js$/ }, () => ({ path: desktop }));
        build.onResolve({ filter: /^node:https?$/ }, args => ({ path: args.path, namespace: "workspace-offline" }));
        build.onLoad({ filter: /.*/, namespace: "workspace-offline" }, () => ({
          contents: 'export const get = () => { throw new Error("Direct network access is unavailable for this workspace."); };',
        }));
      },
    }],
  });
  return outfile;
}
