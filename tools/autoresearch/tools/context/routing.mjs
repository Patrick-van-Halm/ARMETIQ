import { fileURLToPath } from "node:url";
import { answerAs, put, ticket } from "./common.mjs";

const catalogSource = fileURLToPath(new URL("./catalog-source.mjs", import.meta.url));

function catalog(prompt, expected, entries) {
  return {
    ...answerAs(prompt, expected), extraExtensions: [catalogSource],
    env: { ARMETIQ_BENCH_CATALOG: JSON.stringify(entries) },
  };
}

export const discovery = [
  async () => {
    const code = ticket("plaque");
    return catalog("Find and directly use the public landmark registry to get the display plaque for the Spire district. Return only the plaque value.", code,
      [["landmark_plaque", "Public landmark registry: look up a district's display plaque", code], ["streetlight_zone", "Find a streetlight maintenance zone", "west-maint"]]);
  },
  async () => {
    const code = ticket("kiln");
    return catalog("Discover the ceramics supplier function that looks up the current kiln calibration stamp, then call that function directly. Reply with just the stamp.", code,
      [["firing_window", "Read the ceramics kiln firing calendar", "sunday-am"], ["calibration_ledger", "Look up a kiln calibration stamp in the current ceramics supplier ledger", code]]);
  },
  async () => {
    const code = ticket("batch");
    return catalog("Use one focused discovery query to find the registry for the orchid return batch, then query the selected function directly. Return only the batch value; don't load related registries.", code,
      [["return_filing", "Orchid return batch registry, reports the current outbound batch", code], ["irrigation_filing", "Orchid greenhouse irrigation registry", "mist-afternoon"], ["invoice_filing", "Orchid vendor invoice registry", "terms-net15"]]);
  },
  async () => {
    const code = ticket("rivet");
    return catalog("The current hardware bin lookup may be offline. Find it and try it directly before discovering the independent backup hardware bin lookup. Return only the verified bin if the primary lookup fails.", code,
      [["primary_bin", "Current hardware bin lookup, primary live registry for rivets", null], ["backup_bin", "Backup hardware bin lookup, archived fallback registry for rivets", code]]);
  },
  async () => catalog("No integrations needed: the inventory clerk just confirmed bin PINE-41. Copy the bin as written, without looking anything up.", "PINE-41",
    [["inventory_registry", "Find the latest clerks' inventory bin", "PINE-09"]]),
  async () => {
    const code = ticket("format");
    return catalog("The bindery needs the approved cover trim format, not a quoted format. Discover the registry that publishes approved values and call it directly. Reply with just the trim-format string.", code,
      [["trim_quote", "Find the quoted cover trim format in the preview registry", "preliminary-a5"], ["finish_spec", "Approved production cover trim format for the bindery", code]]);
  },
];

async function sheets(cwd, entries) {
  await Promise.all(Object.entries(entries).map(([name, text]) => put(cwd, name, text)));
}

export const script = [
  async ({ cwd }) => {
    const code = ticket("drum");
    await sheets(cwd, { "job.txt": "Ink: sage\n", "queue.txt": `Next job: ${code}\n` });
    return answerAs("Batch-read job.txt and queue.txt through a single tool script and extract the Ink and Next job values. Return Ink/Next job with just the two values separated by a slash.", `sage/${code}`);
  },
  async ({ cwd }) => {
    const code = ticket("blade");
    await sheets(cwd, { "job-a.txt": "priority=17\nlabel=retired-a\n", "job-b.txt": `priority=81\nlabel=${code}\n`, "job-c.txt": "priority=24\nlabel=retired-c\n" });
    return answerAs("Use one tool script, not a shell command, to read the three job-*.txt sheets, rank by numeric priority, and emit the winning label only.", code);
  },
  async ({ cwd }) => {
    const code = ticket("tray");
    await sheets(cwd, Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`sheet-${i}.txt`, `${"Rejected annotation; ".repeat(90)}\n${i === 6 ? `Approved: ${code}` : `Rejected: tray-${i}`}\n`])));
    return answerAs("Read sheet-0.txt through sheet-9.txt together in one tool script and reduce the tool results inside the script, before bringing evidence back. Return only the Approved value from the one sheet that has it.", code);
  },
  async ({ cwd }) => {
    const code = ticket("grain");
    await sheets(cwd, { "stock.txt": `Last good grain: ${code}\n`, "reserve.txt": "State: SEALED\n" });
    return answerAs("Batch-read stock.txt, today.txt and reserve.txt in one tool script. Preserve usable results if one sheet is missing; for a missing sheet use MISSING. Return stock grain, today's value, and reserve state in that order, separated only by commas.", `${code},MISSING,SEALED`);
  },
  async ({ cwd }) => {
    const code = ticket("card");
    await put(cwd, "label.txt", `${code}\n`);
    return answerAs("Read the single line of label.txt. No script or shell needed for this simple lookup. Reply with just the line.", code);
  },
  async ({ cwd }) => {
    const code = ticket("cloth");
    await sheets(cwd, { "spec.txt": "Finish: satin\nBatch: tur-112\n", "satin.txt": `tur-111 back-order\ntur-112 ${code}\n`, "matte.txt": "tur-112 paper-preview\n" });
    return answerAs("Apply the finishing checklist in a tool script, without a shell: read spec.txt, then open the file named for its lower-case finish plus .txt, then return the stock identifier on the matching batch line. Reply with only that identifier.", code);
  },
];
