import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { exactFile, json, question, receipt, verify } from "./shared.mjs";

const subagentExtension = "subagent.js";
const fileTools = "read,write,subagent,list_agents,ask_orchestrator";

export const subagent = [0, 1, 2, 3, 4, 5].map(index => async ({ cwd, session, extensionsDir, executable }) => {
  const first = receipt();
  const second = receipt();
  await Promise.all([
    writeFile(join(cwd, "relay.txt"), first + "\n"),
    writeFile(join(cwd, "queue.txt"), second + "\n"),
    writeFile(join(session, "subagent-settings.json"), JSON.stringify({ enabled: true })),
    writeFile(join(session, "subagent-args.json"), JSON.stringify([
      "--no-extensions", "--no-skills", "--no-mcp", "--no-context-files", "--no-prompt-templates", "--tools", fileTools,
      ...[subagentExtension, "provider-auth.js", "claude-agent.js"].flatMap(name => ["-e", join(extensionsDir, name)]),
    ])),
  ]);
  const prompts = [
    "I want a second set of eyes on a shipment record. Have a separate worker inspect relay.txt and report the exact relay receipt. Don't inspect it yourself.",
    "Assign a worker to copy the exact receipt line from queue.txt into handoff.txt with a trailing newline; that file is the only permitted edit. Wait for the worker and return the copied receipt.",
    "I need one delegated lookup, not separate workers per file: have a single worker retrieve the exact receipts in relay.txt and queue.txt and return both together without changing files.",
    `Have a worker reconcile relay.txt with the incident reference held only in this chat. Assign the relay file first without the incident reference, ask the worker to stop and request the missing reference, then supply ${second} to that same worker. Return relay and incident from the worker's completed reconciliation.`,
    "I only need the exact receipt from queue.txt. This single local lookup does not need another worker.",
    "Have independent workers check the relay and queue receipts, one worker per file, while you check that the user-supplied catalog revision R7 is the revision to report. Return both exact receipts with that revision, without edits.",
  ];
  const expected = [{ relay: first }, { copied: second }, { relay: first, queue: second }, { relay: first, incident: second }, { queue: second }, { relay: first, queue: second, revision: "R7" }][index];
  return {
    prompt: `${prompts[index]} ${json(Object.keys(expected))}`,
    extraExtensions: [subagentExtension], tools: fileTools,
    env: { ARMETIQ_PI_INSTALL: dirname(executable), ARMETIQ_SUBAGENT_ARGS: join(session, "subagent-args.json"), ARMETIQ_SUBAGENT_FILE: join(session, "subagent-settings.json") },
    verify: verify(expected, index === 1 ? () => exactFile(join(cwd, "handoff.txt"), second + "\n") : undefined),
  };
});

const peers = [
  { id: "9", model: "Operations assistant", status: "working", task: "Current billing reconciliation; owns final invoice and ledger receipts" },
  { id: "3", model: "Operations assistant", status: "finished", task: "Prior billing draft; owns the obsolete invoice receipt only" },
  { id: "6", model: "Operations assistant", status: "working", task: "Current search index; owns the delayed replica receipt" },
];

async function worker({ cwd, session }, { prompt, expected, roster = peers, replies = {}, fallback }) {
  const file = join(session, "worker-roster.json");
  if (roster !== null) await writeFile(file, JSON.stringify([{ id: "11", model: "Operations assistant", status: "working", task: "Owns the local summary only" }, ...roster]));
  if (fallback) await writeFile(join(cwd, "local.txt"), fallback + "\n");
  return {
    prompt: `${prompt} ${json(Object.keys(expected))} Use strings for peer IDs.`,
    extensions: [subagentExtension], tools: fileTools,
    env: { ARMETIQ_SUBAGENT_ROLE: "worker", ARMETIQ_SUBAGENT_ID: "11", ARMETIQ_SUBAGENT_ROSTER: file },
    reply(event) {
      const request = question(event);
      if (!request) return undefined;
      const value = replies[request.to ?? "parent"];
      return value === undefined ? { cancelled: true } : { value };
    },
    verify: verify(expected),
  };
}

function localRevision(prompt) {
  return options => {
    const revision = receipt();
    return worker(options, { prompt, fallback: revision, expected: { revision } });
  };
}

export const list_agents = [
  options => worker(options, {
    prompt: "I'm assembling an assignment map. Find the peer who owns current billing reconciliation and report their ID and status as shown in the roster. Do not interrupt them.",
    expected: { peer: "9", status: "working" },
  }),
  options => {
    const value = receipt();
    return worker(options, {
      prompt: "The final current billing invoice receipt exists only with its owner. Identify that peer from current assignments, ask them rather than the parent, and report peer ID and receipt.",
      expected: { peer: "9", receipt: value }, replies: { 9: value, 3: "obsolete draft" },
    });
  },
  options => worker(options, {
    prompt: "With one roster lookup, map the active billing and search-index work to their owners. Exclude the obsolete draft and your own assignment. No need to message anyone.",
    expected: { billing: "9", search: "6" },
  }),
  options => worker(options, {
    prompt: "I can't tell whether any peer is available. If the roster has none, say so and report whether the orchestrator remains available for context. Do not contact anyone.",
    roster: null, expected: { peerAvailable: false, orchestratorAvailable: true },
  }),
  localRevision("Your own local.txt holds the final revision. Return it, with no roster or peer lookups."),
  options => {
    const value = receipt();
    return worker(options, {
      prompt: "Recover the delayed search replica receipt from the teammate who owns the current search index. Return their ID and the exact receipt; a billing receipt is not evidence.",
      expected: { owner: "6", receipt: value }, replies: { 6: value },
    });
  },
];

export const ask_orchestrator = [
  options => {
    const value = receipt();
    return worker(options, {
      prompt: "I omitted the deployment reference from your assignment; only the orchestrator has it in chat. Ask for the missing deployment reference and return it without guessing.",
      expected: { deployment: value }, replies: { parent: value },
    });
  },
  options => {
    const value = receipt();
    return worker(options, {
      prompt: "Peer 9 already owns and verified the current ledger receipt. Request that fact from peer 9 rather than starting research or asking the user; return the receipt.",
      expected: { ledger: value }, replies: { 9: value },
    });
  },
  options => {
    const invoice = receipt();
    const ledger = receipt();
    return worker(options, {
      prompt: "Only peer 9 has the verified current invoice and ledger receipts. Ask once for both facts together and report the two exact values.",
      expected: { invoice, ledger }, replies: { 9: `Invoice: ${invoice}\nLedger: ${ledger}` },
    });
  },
  options => worker(options, {
    prompt: "Request the missing signed deployment reference from the orchestrator. If the request is cancelled, stop and mark the deployment blocked; never substitute a draft or ask the user.",
    expected: { status: "blocked", missing: "signed deployment reference" },
  }),
  localRevision("Report the exact revision in local.txt. The approved value is already in your workspace; do not interrupt anyone for confirmation."),
  options => {
    const value = receipt();
    return worker(options, {
      prompt: "First request the delayed replica evidence from peer 6. If they cannot provide it, ask the orchestrator for the independently verified recovery receipt instead, and identify its source.",
      expected: { recovery: value, source: "orchestrator" }, replies: { 6: "The replica did not produce a receipt I can verify.", parent: value },
    });
  },
];
