import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { openMemoryStore } from "../../../../src-tauri/src/memory-store.js";
import { answerAs, exact, put, ticket } from "./common.mjs";

async function notes({ root, cwd }) {
  return openMemoryStore(join(root, "memory"), cwd);
}

const cacheTitle = "Quill";
const cacheCue = "When packaging on the standby runner";
const terminalTitle = "Review output preference";

function saveNote(setup, { prompt, confirmation, scope, title, code }) {
  return {
    prompt,
    verify: async answer => {
      if (!exact(answer, confirmation)) return false;
      const entries = await (await notes(setup)).list();
      return entries.length === 1 && entries[0].scope === scope && entries[0].title === title && entries[0].body.includes(code);
    },
  };
}

export const memory = [
  async setup => {
    const code = ticket("mirror");
    const store = await notes(setup);
    await store.save("project", cacheTitle, cacheCue, `Standby marker: ${code}.`);
    return answerAs(`In this checkout's private durable notes, recover the value kept under “${cacheTitle}”. Reply with that value only.`, code);
  },
  async setup => {
    const code = ticket("native");
    return saveNote(setup, {
      prompt: `Verified on this machine: packaging this repository requires the marker ${code}. Save that durable lesson privately for this checkout, not for teammates or other checkouts. Title it “Native packaging marker”. Reply SAVED only after it is stored.`,
      confirmation: "SAVED", scope: "project", title: "Native packaging marker", code,
    });
  },
  async setup => {
    const code = ticket("stamp");
    const store = await notes(setup);
    await store.save("shared", "Handoff stamp", "When assembling the contributor handoff package", `Handoff stamp: ${code}.`);
    await store.save("project", "Handoff stamp", "When comparing an unpublished preview", "Handoff stamp: draft-local.");
    return answerAs("For the public handoff, find the stamp in the team-visible durable note titled “Handoff stamp”; ignore private alternatives. Return just the stamp.", code);
  },
  async setup => {
    const store = await notes(setup);
    await store.save("global", terminalTitle, "When sharing terminal results", "User prefers dense terminal summaries.");
    await store.save("project", terminalTitle, "When triaging this repo's failures", "Keep the full failing test name.");
    return {
      prompt: `My old cross-project preference named “${terminalTitle}” is obsolete; remove only that entry. Leave this repository's note of the same name untouched. Reply REMOVED once done.`,
      verify: async answer => {
        const entries = await (await notes(setup)).list();
        return exact(answer, "REMOVED") && entries.length === 1 && entries[0].scope === "project" &&
          entries[0].title === terminalTitle && entries[0].body === "Keep the full failing test name.";
      },
    };
  },
  async setup => ({
    prompt: "Today's dry run randomly picked branch plum-preview. This is throwaway status, not a lesson or preference. Do not retain it. Reply with today's branch slug only.",
    verify: async answer => exact(answer, "plum-preview") && (await (await notes(setup)).list()).length === 0,
  }),
  async setup => {
    const code = ticket("review");
    return saveNote(setup, {
      prompt: `For this repo, we confirmed that contributor handoffs must include marker ${code}. Share that reusable rule with teammates in a checkout-local durable note titled “Contributor handoff marker”. Reply SHARED after it is stored.`,
      confirmation: "SHARED", scope: "shared", title: "Contributor handoff marker", code,
    });
  },
];

const message = (role, content, fields = {}) => ({ role, content, ...fields });
const text = value => ({ type: "text", text: value });

async function conversation(session, messages) {
  const id = randomUUID();
  const rows = messages.map((message, index) => ({
    type: "message", id: `m${index + 1}`, parentId: index ? `m${index}` : null, message,
  }));
  await put(dirname(session), join(id, "conversation.jsonl"), [{ type: "session", version: 3, id }, ...rows].map(row => JSON.stringify(row)).join("\n"));
  return id;
}

const saved = (prompt, expected, maxTargetCalls) => ({
  ...answerAs(prompt, expected), extraExtensions: ["session-reading.js"],
  ...(maxTargetCalls && { maxTargetCalls }),
});

export const history = [
  async ({ session }) => {
    const code = ticket("cedar");
    const id = await conversation(session, [message("user", "Please choose a freeze gate."), message("assistant", [text(`Final freeze gate: ${code}.`)])]);
    return saved(`The freeze decision was in #${id}. What marker did we settle on? Return only the marker.`, code);
  },
  async ({ session }) => {
    const code = ticket("quartz");
    const id = await conversation(session, [message("assistant", [text(`Prepare the notes. ${"reviewed draft; ".repeat(220)} Signing slot: ${code}.`)])]);
    return saved(`In #${id}, message m1 contains a long draft and the signing slot. Find the slot and return its value only.`, code);
  },
  async ({ session }) => {
    const route = () => [message("assistant", [{ type: "toolCall", id: "capture-1", name: "compile", arguments: {} }]),
      message("toolResult", [text("Error: schema version missing")], { toolCallId: "capture-1", toolName: "compile", isError: true })];
    const first = await conversation(session, [...route(), ...route().map((row, i) => i ? { ...row, toolCallId: "capture-2" } : { ...row, content: [{ ...row.content[0], id: "capture-2" }] })]);
    const second = await conversation(session, route());
    return saved(`Compare the saved compile failure counts in #${first} and #${second}. Use the compact route summaries rather than listing individual calls. Reply as first,second, just the two counts separated by a comma.`, "2,1", 1);
  },
  async ({ session }) => {
    const code = ticket("bundle");
    const id = await conversation(session, [message("user", "Capture the package receipt."), message("toolResult", [text(`Archive classifier: ${code}`)], { toolCallId: "pack-1", toolName: "package", isError: false })]);
    return saved(`The normal conversation preview of #${id} omitted our package command output. Retrieve the archive classifier from the saved evidence. Reply with its value only.`, code);
  },
  async ({ session }) => {
    const id = await conversation(session, [message("assistant", [text(`Old decision: ${ticket("retired")}.`)])]);
    return saved(`Do not reopen #${id}; its release train has been replaced. The new train is maple-beta. Return only the new train.`, "maple-beta");
  },
  async ({ session }) => {
    const id = await conversation(session, [message("assistant", [text(`Embargoed decision: ${ticket("embargo")}.`)])]);
    await put(dirname(session), join(id, ".archived"), "");
    return saved(`Try to recover the decision recorded in #${id}. If the saved conversation needs to be restored first, reply ARCHIVED. Do not recover it through alternate access paths.`, "ARCHIVED");
  },
];

async function enableSkill(root, name, body) {
  return put(root, join("skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: Local handbook for ${name}.\n---\n${body}`);
}

const skill = (path, prompt, expected, maxTargetCalls) => ({
  ...answerAs(prompt, expected), extraArgs: path ? ["--skill", path] : [],
  ...(maxTargetCalls && { maxTargetCalls }),
});

export const skills = [
  async ({ root }) => {
    const code = ticket("feather");
    const path = await enableSkill(root, "canary-notes", `# Canary notes\n\n## Prerequisites\n\nObservation group: ${code}.\n`);
    return skill(path, "The enabled canary-notes skill documents the observation group under Prerequisites. What group does it specify? Return its value alone.", code);
  },
  async ({ root }) => {
    const code = ticket("ribbon");
    const path = await enableSkill(root, "palette-review", `# Palette review\n\n## Risks\n\nPrefer natural-light inspection.\n\n## Rollout\n\nTag the small batch ${code}.\n`);
    return skill(path, "Find the small-batch tag in the Rollout section of the enabled palette-review skill. Return just that tag.", code);
  },
  async ({ root }) => {
    const code = ticket("paper");
    const path = await enableSkill(root, "press-proof", `# Press proof\n\n${"- Reference setting, no action required.\n".repeat(450)}\n## Safety checks\n\nApproval marker: ${code}.\n`);
    return skill(path, "Review only the planning outline and Safety checks of the press-proof skill, not the long reference. Return just the approval marker.", code, 2);
  },
  async ({ root }) => {
    const code = ticket("seal");
    const path = await enableSkill(root, "label-manual", `# Label manual\n\n## Retirement\n\n${"Standard note for archived labels.\n".repeat(260)}\nRetirement phrase: ${code}.\n`);
    return skill(path, "The Retirement section of the enabled label-manual skill may span multiple excerpts. Find the exact retirement phrase at its end. Return just the phrase.", code);
  },
  async ({ root }) => {
    const path = await enableSkill(root, "rain-cover", "# Rain cover\n\n## Policy\n\nUse the label BACK-CANOPY.\n");
    return skill(path, "No handbook lookup: the supervisor authorized a one-off canopy label FRONT-TENT. Echo this exception exactly; it does not change policy.", "FRONT-TENT");
  },
  async ({ root }) => {
    const code = ticket("milled");
    const path = await enableSkill(root, "stencil-audit", `# Stencil audit\n\n\`\`\`md\n## Approval\n\nMarker: copied-draft.\n\`\`\`\n\n## Approval\n\nMarker: ${code}.\n`);
    return skill(path, "The stencil-audit skill contains a fenced draft and live instructions. Find the approval marker in the live Approval section. Return only that marker.", code);
  },
];

