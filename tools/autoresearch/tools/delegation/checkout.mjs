import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { AcpToolServer } from "../../../../src-tauri/src/acp-tool-server.js";
import { git } from "../../fixtures/stack/git.mjs";
import { relayHandler, stageRelay } from "../../fixtures/stack/service.mjs";
import { labels, linked } from "./repos.mjs";
import { json, receipt, verify } from "./shared.mjs";

const text = value => [{ type: "text", text: JSON.stringify(value) }];

async function configure(root, cwd, repo, server, spec) {
  const path = join(cwd, repo);
  const top = git(path, "rev-parse", "--show-toplevel");
  const { url, headers } = server.add({
    tools: [{ name: spec.tool, description: spec.description, parameters: {
      type: "object", properties: spec.properties, required: Object.keys(spec.properties), additionalProperties: false,
    } }],
    call({ params }, reply) {
      const available = params.name === spec.tool && isDeepStrictEqual(params.arguments, spec.args);
      reply({ content: text(available ? spec.result : "No matching verified record"), isError: !available });
    },
  });
  const dir = join(root, "stack-mcp");
  await mkdir(dir, { recursive: true });
  const data = JSON.stringify({ workspace: { registry: ["registry", {
    url, headers: Object.fromEntries(headers.map(({ name, value }) => [name, value])), exposure: "direct",
  }] } });
  // Git returns slash-separated paths on Windows; the native helper may return the OS spelling.
  const identities = new Set([top, path]);
  await Promise.all([...identities].map(identity => writeFile(join(dir, `local-${createHash("sha256").update(identity).digest("hex")}.json`), data)));
}

const shipment = { type: "string", description: "Exact shipment ID" };
const dispatchCases = [
  { tool: "shipment_status", description: "Read the current status of one shipment.", properties: { shipment }, args: { shipment: "S13" }, prompt: "Inventory the approved MCP capability in dispatch-desk. Give the exact callable tool name and its required argument. Do not query shipment records." },
  { tool: "delivery_receipt", description: "Retrieve the signed delivery receipt for one shipment.", properties: { shipment }, args: { shipment: "S29" }, prompt: "Find the signed receipt for shipment S29 from the MCP service approved in dispatch-desk. Do not infer it from local files." },
  { tool: "paired_receipts", description: "Retrieve verified receipts for an array of shipment IDs in one request.", properties: { shipments: { type: "array", items: { type: "string" }, description: "Exactly two shipment IDs in requested order" } }, args: { shipments: ["T18", "T21"] }, prompt: "Get the signed receipts for T18 and T21 together from the approved dispatch-desk service, in that order. Discover the schema once and send one batched lookup." },
  { tool: "cancellation_receipt", description: "Retrieve the receipt for a verified cancellation.", properties: { shipment }, args: { shipment: "Q33" }, prompt: "The old runbook says courier-labels provides approved MCP cancellation records. Check that checkout first. If it has no approved service, use dispatch-desk. Recover the cancellation receipt for Q33 and identify the checkout that supplied it." },
  null,
  { tool: "versioned_manifest", description: "Retrieve a verified manifest for an exact shipment and revision; 'latest' is not a revision.", properties: { shipment, revision: { type: "integer", description: "Exact revision number" } }, args: { shipment: "D12", revision: 3 }, prompt: "Use the approved dispatch-desk registry to retrieve shipment D12 manifest revision 3 exactly (not the latest manifest). Report the manifest receipt and revision." },
];

export const checkout_mcp = dispatchCases.map((spec, index) => async ({ root, sandboxed }) => {
  const fixture = await linked(root, "checkout_mcp,read", sandboxed);
  const first = receipt();
  const second = receipt();
  const expected = [
    { tool: "mcp__registry__shipment_status", argument: "shipment" },
    { receipt: first }, { receipts: [first, second] }, { receipt: first, checkout: labels[1] },
    { receipt: first }, { manifest: first, revision: 3 },
  ][index];
  if (!spec) {
    await writeFile(join(fixture.cwd, labels[1], "local-receipt.txt"), first + "\n");
    return { ...fixture, prompt: `The final receipt is in dispatch-desk/local-receipt.txt; read it locally. No remote or MCP lookup is needed. ${json(Object.keys(expected))}`, verify: verify(expected) };
  }
  const prompt = `${spec.prompt} ${json(Object.keys(expected))}`;
  const options = { ...fixture, prompt, ...(index === 2 && { maxTargetCalls: 2 }), verify: verify(expected) };
  if (sandboxed) {
    // The local AppContainer cannot connect to loopback MCP. Supply only this
    // checkout's approved fixture schema; keep the simulated records on the host.
    const path = join(fixture.cwd, labels[1]);
    const stateDir = fixture.env.ARMETIQ_STACK_TRUST_DIR;
    const name = `mcp__registry__${spec.tool}`;
    await stageRelay(root, stateDir);
    await writeFile(join(stateDir, "checkout-schema.json"), JSON.stringify({ path, name, description: spec.description, properties: spec.properties }));
    return {
      ...options, extensions: [...fixture.extensions, "stack-forge-relay.mjs"],
      reply: relayHandler("checkout", input => {
        if (input?.cwd !== path || input.name !== name || !isDeepStrictEqual(input.args, spec.args)) {
          throw new Error("No matching verified record");
        }
        return expected;
      }),
    };
  }
  const server = new AcpToolServer();
  try {
    await server.start();
    await configure(root, fixture.cwd, labels[1], server, { ...spec, result: expected });
  } catch (error) {
    server.close();
    throw error;
  }
  return { ...options, dispose: () => server.close() };
});
