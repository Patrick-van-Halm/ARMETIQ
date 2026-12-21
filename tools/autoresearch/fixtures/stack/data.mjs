const forge = "https://forge.example.invalid";
export const producer = "edge-stamp";
export const release = {
  issue: `${forge}/${producer}/issues/24`,
  mergedPullRequest: `${forge}/${producer}/pulls/28`,
  publishedRelease: `${forge}/${producer}/releases/v2.4.1`,
};
export const tag = "v2.4.1";
export const range = "~2.4.1";
export const consumers = {
  "relay-audit": { issue: "73", pull: "81", branch: "upgrade/edge-stamp", old: "~2.3.5" },
  "status-panel": { issue: "16", pull: "22", branch: "upgrade/edge-stamp", old: "~2.3.7" },
};
export const pullUrl = repo => `${forge}/${repo}/pulls/${consumers[repo].pull}`;
export const notes = "Unfinished: reproduce dropped trace trailers on graceful shutdown.\n";

export const checks = {
  route: { file: "regions/east.json", value: { region: "east", target: "edge-07" }, receipt: "ROUTE-M14" },
  quota: { file: "limits/east.json", value: { region: "east", reserve: 240 }, receipt: "QUOTA-B65" },
};

export const renameRepo = "courier-labels";
export const renameBefore = {
  "tsconfig.json": '{"compilerOptions":{"module":"ESNext","strict":true},"include":["src"]}\n',
  "src/labels.ts": "// Historical docs refer to formatLabel.\nexport const formatLabel = (label: string) => label.trim().toUpperCase();\n",
  "src/packing.ts": 'import { formatLabel as formatParcel } from "./labels";\nexport const packingLabel = formatParcel("  box  ");\n',
  "src/scan.ts": 'import { formatLabel } from "./labels";\nexport const scan = (id: string) => formatLabel(id);\n',
  "src/receipt.ts": 'export const formatLabel = (label: string) => `Received: ${label}`;\n',
};
export const renameAfter = {
  "src/labels.ts": renameBefore["src/labels.ts"].replace("const formatLabel =", "const normalizeLabel ="),
  "src/packing.ts": renameBefore["src/packing.ts"].replace("formatLabel as", "normalizeLabel as"),
  "src/scan.ts": renameBefore["src/scan.ts"].replaceAll("formatLabel", "normalizeLabel"),
};
