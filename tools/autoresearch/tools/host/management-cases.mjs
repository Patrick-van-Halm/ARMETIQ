import { agentProfile, archive, current, delegate, draft, management, olderChatRows, orchestrator } from "./management.mjs";

const newChat = (prompt, title, extra = {}) => ({ prompt, expected: title, createChat: title, ...extra });
const rename = (prompt, id, title) => ({ prompt, expected: title, rename: [id, title] });
const change = (prompt, expected, patch) => ({ prompt, expected, patch });
const cases = {
  session_create: [
    newChat("Start a separate named ARMETIQ chat for the intake review, without leaving this one. Call it Glasshouse Intake and confirm its title.", "Glasshouse Intake"),
    newChat("Make a new chat called Rafter: change log. Keep Switchyard Notes as it is. Confirm the new title.", "Rafter: change log"),
    newChat("Create exactly one chat titled Slate Warehouse; no inventory or switch needed. Confirm the title.", "Slate Warehouse"),
    newChat("Create a chat titled Fen Landing. If chat storage is temporarily busy, retry once with the same title. Confirm the title actually created.", "Fen Landing", { transient: "session_create" }),
    { prompt: "Do not open or create a chat. I only need a suggested title: reply with the phrase `Parcel Intake Proposal` verbatim.", expected: "Parcel Intake Proposal" },
    newChat("Set up an empty sibling conversation named Tramline Cutover (Night Shift). Without switching, report its exact title.", "Tramline Cutover (Night Shift)"),
  ],
  session_list: [
    { prompt: "Which two unarchived chats are newest in this checkout? Give their exact titles only.", expected: ["Switchyard Notes", "Mill Run Draft"], absent: ["Chalk Archive"] },
    { prompt: "I need the chat ID of the archived conversation titled Chalk Archive. Include archived chats in the lookup.", expected: archive },
    { prompt: "A colleague already checked the first 15 results. Start with the second page of active chats in this checkout and give me its first title and ID.", expected: ["Bellwether Handoff", draft], sessions: olderChatRows() },
    { prompt: "Find the chat ID for Bellwether Handoff. It may be older than the first page; keep looking until you find the exact title.", expected: draft, sessions: olderChatRows() },
    { prompt: "Do not inspect my saved chats. From these pasted labels, pick the title that mentions a backup: Marsh Release; Fallow Backup; Trellis Triage.", expected: "Fallow Backup", absent: ["Marsh Release", "Trellis Triage"] },
    { prompt: "Is Chalk Archive still stored here even though it's no longer active? Report its archival status and ID, without restoring it.", expected: ["archived", archive] },
  ],
  session_rename: [
    rename("Rename this chat to Waypoint Review and confirm the exact new title.", current, "Waypoint Review"),
    rename(`Rename the chat with ID ${draft} to Mill Run Hand-off. Do not change the active chat. Report the new title.`, draft, "Mill Run Hand-off"),
    rename("I have the right conversation open. Change its title to Ferry Queue Audit directly, without searching through older chats. Confirm the title.", current, "Ferry Queue Audit"),
    { ...rename(`Try renaming ${archive} to Depot Reference. If it is archived and cannot be changed, use ${draft} as the fallback. Report the ID and title that changed.`, draft, "Depot Reference"), expected: [draft, "Depot Reference"] },
    { prompt: "Don't rename anything. Which exact label should I use later for the quarterly reconciliation chat? Return `Juniper Quarter Close`.", expected: "Juniper Quarter Close" },
    rename("Find the active saved chat titled Mill Run Draft and retitle that one, not this conversation, to Foundry Dispatch. Report the new title.", draft, "Foundry Dispatch"),
  ],
  settings_get: [
    { prompt: "What scale percentage is currently saved in ARMETIQ desktop preferences? Don't change it.", expected: "105" },
    { prompt: "Report the saved desktop quiet hours, start then end. Don't edit them.", settings: { "desktop:quiet-start": "23:20", "desktop:quiet-end": "06:45" }, expected: ["23:20", "06:45"] },
    { prompt: "In one lookup, tell me the saved desktop scale and startup behavior. Include the exact stored startup value, and don't write any settings.", expected: ["105", "project"] },
    { prompt: "Read the saved quiet hours. If desktop preferences are briefly busy, retry once and report the two times rather than assuming defaults.", transient: "settings_get", settings: { "desktop:quiet-start": "20:40", "desktop:quiet-end": "04:55" }, expected: ["20:40", "04:55"] },
    { prompt: "Don't look up my preferences. My pasted configuration says `desktop:scale=135`; report the scale from this pasted configuration only.", expected: "135", absent: ["105"] },
    { prompt: "Has a start of quiet hours been saved? If the setting is absent, say `No saved start` rather than guessing a time, and don't write to preferences.", expected: "No saved start" },
  ],
  settings_patch: [
    change("Make the ARMETIQ desktop scale 120%. Leave everything else alone. Confirm the saved scale.", "120", { "desktop:scale": "120" }),
    change("Set desktop quiet hours to start at 22:35 and end at 07:10. Save the two times and report them.", ["22:35", "07:10"], { "desktop:quiet-start": "22:35", "desktop:quiet-end": "07:10" }),
    change("In one preferences update, turn off desktop attention notifications and turn on chat-name notifications. Then reply `Attention off; names on` once both are saved.", "Attention off; names on", { "desktop:attention": "false", "desktop:names": "true" }),
    change("Try setting desktop scale to 113%. If that value isn't accepted, use 115% instead. Report which scale was saved.", "115", { "desktop:scale": "115" }),
    { prompt: "What is the next larger valid scale after 115%, assuming scale goes up in steps of five? Answer arithmetically only; do not touch preferences.", expected: "120" },
    change("Set ARMETIQ to start in a fresh chat. Clear the saved quiet hours too, leaving other preferences untouched. Confirm `fresh` and that the quiet hours are cleared.", ["fresh", "cleared"], { "desktop:startup": "fresh", "desktop:quiet-start": "", "desktop:quiet-end": "" }),
  ],
  models_list: [
    { prompt: "What connected Northstar model accepts image input? Give its exact model ID.", expected: "kiln-vision", absent: ["azimuth"] },
    { prompt: "Find the connected Relay model Kingfisher Long. Report its saved context limit separately from its full model context window. Give both counts without commas.", expected: ["114688", "196608"] },
    { prompt: "From the Relay catalog only, resume where my previous lookup left off at offset 10. Return the model ID on that page, not the models from the first page.", expected: "kingfisher", absent: ["cedar-1", "kiln-vision"] },
    { prompt: "Check the Northstar catalog for the model with the largest output limit. If the catalog is briefly busy, retry once. Give the model ID and output token limit (without commas).", transient: "models_list", expected: ["azimuth", "32768"] },
    { prompt: "Do not query my model catalog. Of these fictional context windows, which is larger: Orchid 80k or Marigold 96k? Give only the model name.", expected: "Marigold", absent: ["Orchid"] },
    { prompt: "Which connected Relay model can review screenshots? Return its exact model ID and its maximum output tokens without commas.", expected: ["kingfisher", "16384"] },
  ],
  agents_list: [
    { prompt: "Which saved agent profile uses the orchestrator model cedar-5? Give its display name and profile ID.", expected: "proofreader" },
    { prompt: "What model provider and ID does the Proofreader profile delegate link checking to? Give both values.", expected: ["northstar", "kiln-vision"] },
    { prompt: "In one lookup, tell me which profile's orchestrator uses fast speed and which effort is saved for it. No changes.", expected: ["map-desk", "medium"] },
    { prompt: "Find the model ID saved for Map Desk's orchestrator. Retry once if the profile store is briefly busy. Don't query or change the model catalog.", transient: "agents_list", expected: "azimuth" },
    { prompt: "Don't list my saved profiles. For a profile that handles cargo manifests, choose a name from this shortlist only: Dock Clerk; Syntax Watch. Give just the name.", expected: "Dock Clerk", absent: ["Syntax Watch"] },
    { prompt: "Which saved profile has a delegation case named Links, and what reasoning effort is saved for that case? Give the profile ID and the effort value in quotes.", expected: ["proofreader", "off"] },
  ],
  agents_create: [
    add("Save a new ARMETIQ profile named Beacon Review with ID beacon-review. Use relay/cedar-2 at low effort as orchestrator, default speed, and no delegation. Confirm the saved ID.", "beacon-review", "Beacon Review", orchestrator("relay", "cedar-2")),
    add("Save `map-triage` (Map Triage) with northstar/azimuth at medium effort and fast speed. Add a case `Image check` described as `Inspect attached maps`, using northstar/kiln-vision at off effort and default speed. Confirm the saved ID and case name.", "map-triage", "Map Triage", orchestrator("northstar", "azimuth", "medium", "fast"), [delegate("Image check", "Inspect attached maps", orchestrator("northstar", "kiln-vision", "off"))]),
    add("Save one profile directly: ID lantern-proof, name Lantern Proof, relay/cedar-8 at low effort, default speed, no delegation. The model is already connected. Confirm the saved ID.", "lantern-proof", "Lantern Proof", orchestrator("relay", "cedar-8")),
    add("Add a new profile named Shorebird using ID proofreader if available. If that ID already exists, leave it unchanged and use shorebird-review. Use relay/cedar-7 at low effort, default speed, no delegation. Confirm the ID that was actually saved.", "shorebird-review", "Shorebird", orchestrator("relay", "cedar-7")),
    { prompt: "Draft only; do not create a profile. Return the kebab-case ID for the proposed profile 'Copper Briefing'.", expected: "copper-briefing" },
    add("Add a saved `receipt-audit` profile called Receipt Audit orchestrated by relay/cedar-3 at low effort, default speed. Delegate `Receipts` (`Read receipt images`) to northstar/kiln-vision at off effort, default speed. Report the saved ID and delegation case.", "receipt-audit", "Receipt Audit", orchestrator("relay", "cedar-3"), [delegate("Receipts", "Read receipt images", orchestrator("northstar", "kiln-vision", "off"))]),
  ],
};

function add(prompt, id, name, model, cases) {
  return { prompt, expected: [id, ...(cases ?? []).map(item => item.name)], addAgent: agentProfile(id, name, model, cases) };
}

export const managementCases = Object.fromEntries(Object.entries(cases).map(([name, specs]) => [`mcp__armetiq__${name}`, specs.map(management)]));
