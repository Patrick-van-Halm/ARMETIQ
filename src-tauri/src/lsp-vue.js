import { pathToFileURL } from "node:url";
import { TsServer } from "./code-navigation.js";

const vueCommands = new Set(["_vue:projectInfo", "_vue:getComponentNames", "_vue:getElementNames"]);
const tsPath = (file) => file.replaceAll("\\", "/");

export class VueCompanion {
  constructor(server, root, client) {
    const { tsserver, pluginRoot } = server.entryFiles;
    this.root = root;
    this.client = client;
    this.ts = new TsServer(tsserver, root, { executable: server.executable, args: [
      "--globalPlugins", "@vue/typescript-plugin", "--pluginProbeLocations", pluginRoot, "--allowLocalPluginLoads",
    ] });
    this.opened = new Set();
  }

  async open(file, text, signal) {
    const path = tsPath(file);
    if (this.opened.has(path)) this.ts.send("close", { file: path });
    await this.ts.request("updateOpen", { openFiles: [{ file: path, fileContent: text, projectRootPath: this.root }],
      changedFiles: [], closedFiles: [] }, signal);
    this.opened.add(path);
  }

  closeFile(file) {
    const path = tsPath(file);
    if (this.opened.delete(path)) this.ts.send("close", { file: path });
  }

  async relay(requests) {
    if (!Array.isArray(requests)) return;
    for (const tuple of requests.slice(0, 16)) {
      if (!Array.isArray(tuple)) continue;
      const [id, command, args] = tuple;
      if (!Number.isSafeInteger(id) && typeof id !== "string") continue;
      const file = Array.isArray(args) ? args[0] : args?.file;
      let response = null;
      if (vueCommands.has(command) && typeof file === "string" && this.opened.has(tsPath(file))) {
        response = await this.ts.request(command, args).catch(() => null);
      }
      this.client.notify("tsserver/response", [[id, response ?? null]]);
    }
  }

  async references(file, position, signal) {
    const result = await this.ts.request("references", { file: tsPath(file), line: position.line + 1, offset: position.character + 1 }, signal);
    return (result?.refs ?? []).map((ref) => ({ uri: pathToFileURL(ref.file).href,
      range: { start: { line: ref.start.line - 1, character: ref.start.offset - 1 } } }));
  }

  close() {
    this.ts.close();
  }
}
