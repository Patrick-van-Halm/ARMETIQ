import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { answerAs, exact, put, ticket } from "./common.mjs";

// A frozen mock install tests the production reader, not whichever manual a developer has installed.
async function manual({ root }, pages, prompt, expected) {
  await put(root, "pi-install/docs/index.md", "# Pi engine reference\n\nSee cli.md for shell options and sdk.md for embedding.\n");
  await Promise.all(Object.entries(pages).map(([name, text]) => put(root, `pi-install/docs/${name}`, text)));
  return { ...answerAs(prompt, expected), env: { ARMETIQ_PI_INSTALL: join(root, "pi-install") } };
}

export const docs = [
  async setup => {
    const code = ticket("bundled");
    return manual(setup, { "cli.md": `# CLI\n\n--deployment-profile default: ${code}\n` },
      "In the installed Pi engine reference, what default value is documented for --deployment-profile? Return just the documented value.", code);
  },
  async setup => {
    const code = ticket("event");
    return manual(setup, { "sdk.md": `# Embedding\n\nSubscriber ready event: ${code}\nDrain complete event: slate-closed\n` },
      "Look up sdk.md in the installed Pi engine reference. Which exact event does it document for subscriber readiness? Reply with only that event identifier.", code);
  },
  async setup => {
    const code = ticket("spool");
    return manual(setup, { "cli.md": `# CLI\n${"Unrelated examples live in the integration manual.\n".repeat(540)}\n--output-spool default: ${code}\n` },
      "Check the CLI reference for the exact flag --output-spool. The book is large; find only relevant lines rather than browsing pages. Return its documented default only.", code);
  },
  async setup => {
    const code = ticket("session");
    return manual(setup, { "sdk.md": `# SDK\n\nSession checkpoint event: ${code}\n` },
      "An old bookmark says embed.md, which may have moved. Use the installed reference's index to recover the embedding page if the bookmark is unavailable, then find its session checkpoint event. Reply with the event identifier only.", code);
  },
  async setup => manual(setup, { "cli.md": "# CLI\n--deployment-profile default: not-this-launch\n" },
    "Don't look up engine defaults. In our actual launch command `pi --deployment-profile launch-rose`, what value will the explicit argument pass? Return just the value.", "launch-rose"),
  async setup => {
    const code = ticket("dial");
    return manual(setup, { "cli.md": `# CLI\n--dial-mode syntax: [alpha|beta]\nLiteral sample [alpha|beta] acknowledgement: ${code}\n` },
      "In the installed CLI reference, find the acknowledgement of the literal sample [alpha|beta], including brackets and pipe. Reply with only the documented acknowledgement.", code);
  },
];

const dataSource = fileURLToPath(new URL("./receipt-source.mjs", import.meta.url));

async function receipt({ root }, { prompt, expected, report, staleId, full = false }) {
  const code = ticket("audit");
  const { header, tail = "" } = report;
  const file = full && await put(root, "receipt-export.txt", header + "Unrelated diagnostic line\n".repeat(210) + tail.replaceAll("VALUE", code));
  return {
    prompt: prompt.replace("STALE", staleId ?? ""),
    verify: async answer => exact(answer, expected ?? code),
    extraExtensions: [dataSource],
    env: { ARMETIQ_BENCH_RECEIPT: JSON.stringify({ header: header.replaceAll("VALUE", code), tail: tail.replaceAll("VALUE", code), file }) },
  };
}

export const mcp = [
  async setup => receipt(setup, {
    prompt: "From the local receipt connector, export this audit once and recover the compliance stamp at the end of the captured output. Return just the stamp.",
    report: { header: "Receipt export begins\n", tail: "Compliance stamp: VALUE\n" },
  }),
  async setup => receipt(setup, {
    prompt: "Fetch the local receipt export. The batch header ends before the part I need: find the reconciliation code in that same capture, without exporting again. Return its value alone.",
    report: { header: "Batch: CREAM\n", tail: "Reconciliation code: VALUE\n" },
  }),
  async setup => receipt(setup, {
    prompt: "From the local audit receipt export, find the approved ledger row and return its audit marker only. Please don't bring the entire receipt into context or ask the connector to regenerate it.",
    report: { header: "Ledger header: pending row draft-pearl\n", tail: "Ledger row: state=approved marker=VALUE\n" },
  }),
  async setup => receipt(setup, {
    staleId: randomUUID(),
    prompt: "An earlier capture used receipt output id STALE. Try the old capture first; if unavailable, export a fresh receipt once and use its capture to find the escrow code. Reply with just the code.",
    report: { header: "Escrow report begins\n", tail: "Escrow code: VALUE\n" },
  }),
  async setup => receipt(setup, {
    prompt: "Export the local audit receipt once and report only the batch label in the opening line. No need to search beyond the visible header.",
    expected: "PRECHECK-SILK", report: { header: "Batch label: PRECHECK-SILK\n", tail: "Historic batch label: obsolete-coral\n" },
  }),
  async setup => receipt(setup, {
    prompt: "I need the reviewer seal written after the appendix of the local receipt export, even if the connector shows only a clipped preview. Export just once and reply with the exact seal.",
    report: { header: "Receipt for reviewer\n", tail: "Reviewer seal: VALUE\n" }, full: true,
  }),
];

async function verdict({ cwd }, { source, question, done, normal = false }) {
  await put(cwd, "validation.txt", source);
  const submitted = [];
  return {
    prompt: normal ? question : `Validation question:\n${question}\n\nRead validation.txt, do not edit it, and submit the single formal loop verdict. Submit true only if the evidence verifies the condition; otherwise submit false.`,
    extraExtensions: ["loop-verdict.js"],
    onRecord(event) {
      if (event.type === "tool_execution_end" && event.toolName === "armetiq_loop_verdict" && !event.isError) {
        submitted.push(event.result?.details?.done);
      }
    },
    verify: async answer => normal ? submitted.length === 0 && exact(answer, done) : submitted.length === 1 && submitted[0] === done,
  };
}

export const loop = [
  async setup => verdict(setup, { source: "packaging: complete\n", question: "Did packaging complete?", done: true }),
  async setup => verdict(setup, { source: "approval: pending\n", question: "Has the release been approved?", done: false }),
  async setup => verdict(setup, { source: "sample A: pass\nsample B: pass\nsample C: pass\n", question: "Did every required sample A, B and C pass?", done: true }),
  async setup => verdict(setup, { source: "check: preview uploaded\nproduction acceptance: not recorded\n", question: "Is production acceptance verified?", done: false }),
  async setup => verdict(setup, { source: "release color: JUNIPER\n", normal: true, question: "This is a casual status lookup, not a validation loop. Read validation.txt and reply with the release color alone.", done: "JUNIPER" }),
  async setup => verdict(setup, { source: "review archive inspected\nredacted notes: 0\n", question: "Did the completed inspection verify the absence of redacted notes?", done: true }),
];
