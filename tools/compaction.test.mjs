import assert from "node:assert/strict";
import test from "node:test";
import modelContext from "../src-tauri/src/model-context.js";
import { gradeRecall } from "./compaction-replay.mjs";

test("correct guesses require literal summary evidence, not substrings or a matching control", () => {
  const probes = [["device", "/dev/sda5"], ["count", "815,000"], ["step", "P67"], ["site", "Site 2"]];
  const result = gradeRecall("/dev/sda5|815000|P67|Site 3", "/dev/sda50, 815,000 visits, Site 2", probes);
  assert.deepEqual(result.answers, [true, true, true, false]);
  assert.deepEqual(result.spans, [false, true, false, true]);
  assert.deepEqual(result.supported, [false, true, false, false]);
});

const hooks = new Map();
modelContext({ on: (name, handler) => hooks.set(name, handler), registerCommand() {} });

test("recall uses only unedited, archived user text on the current branch", () => {
  const entries = new Map();
  let leaf;
  const sessionManager = { getLeafEntry: () => leaf, getEntry: id => entries.get(id) };
  function append(id, entry) {
    leaf = { id, parentId: leaf?.id, ...entry };
    entries.set(id, leaf);
  }
  function message(id, role) {
    append(id, { type: "message", message: { role, content: "station relay " + id + "\nAuthorization: Bearer private" } });
  }
  message("original", "user");
  message("hidden", "toolResult");
  message("recent", "user");
  append("cut", { type: "compaction", summary: "prior", firstKeptEntryId: "recent" });
  const messages = [{ role: "compactionSummary", summary: "prior" }, { role: "user", content: "What station relay?" }];
  const recall = () => hooks.get("context")({ messages }, { sessionManager })?.messages.at(-2).content;
  const quote = recall();
  assert.match(quote, /original/);
  assert.doesNotMatch(quote, /private|hidden|recent/);
  assert.equal(messages.length, 2);
  append("remove", { type: "context_edit", targetId: "original" });
  assert.equal(recall(), undefined);
  leaf = undefined;
  message("alternate", "user");
  message("tail", "user");
  append("other", { type: "compaction", summary: "prior", firstKeptEntryId: "tail" });
  assert.match(recall(), /alternate/);
  assert.doesNotMatch(recall(), /original/);
});

test("timestamp recall keeps the reply inside a busy minute despite a stronger nearby keyword match", () => {
  const content = [
    "[12:04] station relay code: obsolete",
    "[12:05] station relay",
    `[12:05] ${"waiting ".repeat(34)}code: Citrine`,
    `[12:05] ${"unrelated ".repeat(40)}`,
  ].join("\n");
  const entries = [
    { type: "message", message: { role: "user", content } },
    { type: "message", message: { role: "user", content: "continue" } },
    { type: "compaction", summary: "prior", firstKeptEntryId: "1" },
  ].map((entry, i) => ({ ...entry, id: String(i), parentId: i ? String(i - 1) : null }));
  const sessionManager = { getLeafEntry: () => entries.at(-1), getEntry: id => entries[Number(id)] };
  const messages = [{ role: "compactionSummary", summary: "prior" }, { role: "user", content: "What station relay code at 12:05?" }];
  const quote = hooks.get("context")({ messages }, { sessionManager }).messages.at(-2).content;
  assert.match(quote, /Citrine/);
  assert.doesNotMatch(quote, /obsolete/);
});

function prepare(summary, readFiles, modifiedFiles = []) {
  const prior = { type: "compaction", summary, details: { readFiles, modifiedFiles } };
  const fileOps = { read: new Set([...readFiles, "active.ts"]), written: new Set(), edited: new Set(["changed.ts", ...modifiedFiles]) };
  const preparation = {
    previousSummary: summary, fileOps, turnPrefixMessages: [],
    messagesToSummarize: [
      { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: "active.ts" } }] },
      { role: "toolResult", nestedCalls: { calls: [
        { name: "read", arguments: { path: readFiles[0] } },
        ...modifiedFiles.map((path) => ({ name: "grep", arguments: { path } })),
      ] } },
    ],
  };
  hooks.get("session_before_compact")({ preparation, branchEntries: [prior] });
  assert.equal(prior.summary, summary);
  return preparation;
}

test("compaction bounds inherited file lists and completed work without cutting open tasks", () => {
  const files = Array.from({ length: 500 }, (_, i) => `src/old-file-${i}.ts`);
  const progress = "## Goal\nKeep auth working\n### Done\n- [x] Pinned required schema v7\n" + "- [x] old work\n".repeat(500);
  const active = "- [x] Latest fix\n### In Progress\n- [ ] Verify login\n## Key Decisions\nKeep SSO";
  const { previousSummary, fileOps } = prepare(`${progress}${active}\n\n<read-files>\n${files.join("\n")}\n</read-files>`, files);
  assert.ok(previousSummary.startsWith("## Goal\nKeep auth working"));
  assert.ok(previousSummary.includes("Pinned required schema v7"));
  assert.ok(previousSummary.includes("old work (×500)"));
  assert.ok(previousSummary.endsWith(active));
  assert.ok(previousSummary.length < 4300);
  assert.ok(fileOps.read.has("active.ts"));
  assert.ok(fileOps.read.has(files[0]));
  assert.ok(fileOps.edited.has("changed.ts"));
  assert.ok([...fileOps.read, ...fileOps.edited].join("\n").length <= 4096);
  assert.ok(prepare("Earlier work", [], files).fileOps.read.has("active.ts"));
});

test("large completed checklists keep recent and protected work and recall older details only on their branch", () => {
  const task = "- [x] Installed the station relay. Calibration label Citrine-482. " + "detail ".repeat(32);
  const items = Array.from({ length: 80 }, (_, i) => `- [x] Updated the fixture ${i} adapter. ${"detail ".repeat(35)}`);
  const protectedItem = `${items[0]} Pinned schema v7.`;
  const nested = `${items[1]}\n  Follow-up note`;
  const tail = "\n### In Progress\n- [ ] Verify login\n## Key Decisions\nKeep SSO";
  const original = ["## Progress", "### Done", "#### Setup", task, protectedItem, nested, ...items].join("\n") + tail;
  const prior = { id: "aaaa1111", type: "compaction", summary: original };
  const fold = entry => {
    const preparation = prepare("", []);
    preparation.previousSummary = entry.summary;
    hooks.get("session_before_compact")({ preparation, branchEntries: [entry] });
    return preparation.previousSummary;
  };
  const summary = fold(prior);
  assert.ok(summary.length < original.length / 2);
  assert.match(summary, /Installed the station relay\./);
  assert.doesNotMatch(summary, /Citrine/);
  assert.ok(summary.includes(protectedItem) && summary.includes(nested));
  assert.ok(summary.endsWith(items.slice(-12).join("\n") + tail));
  const current = { ...prior, id: "bbbb2222", parentId: prior.id, summary };
  assert.equal(fold(current), summary);
  assert.equal(prior.summary, original);
  const messages = [{ role: "compactionSummary", summary }, { role: "user", content: "What station relay calibration label?" }];
  const recall = parent => hooks.get("context")({ messages }, {
    sessionManager: { getLeafEntry: () => current, getEntry: id => id === prior.id ? parent : undefined },
  });
  assert.match(recall(prior).messages.at(-2).content, /Citrine-482/);
  assert.equal(recall(undefined), undefined);
  assert.equal(recall({ ...prior, type: "context_edit" }), undefined);
});

test("deep history restores verified task and stable context ranges without folding new context", () => {
  const tasks = Array.from({ length: 180 }, (_, i) => `- [x] Built adapter ${i}. ${"details ".repeat(36)}`);
  tasks[0] = "- [x] Station relay code Citrine-482. Never publish keys.";
  const context = `## Critical Context\n- Tunnel port 8312\n${"- Reference material\n".repeat(500)}`;
  const previous = { type: "compaction", id: "aaaa1111", summary: context };
  const body = ["## Progress", "### Done", ...tasks, "### In Progress", "- [ ] Verify login", context].join("\n");
  const prior = { ...previous, id: "bbbb2222", summary: `${body}- New endpoint remains local` };
  const preparation = prepare("", []);
  preparation.previousSummary = prior.summary;
  hooks.get("session_before_compact")({ preparation, branchEntries: [previous, prior] });
  const summary = preparation.previousSummary;
  assert.ok(summary.length < body.length / 2);
  assert.ok(summary.includes("Never publish keys.") && summary.includes(tasks.at(-12)));
  assert.ok(summary.includes("Verify login") && summary.includes("New endpoint remains local"));
  assert.doesNotMatch(summary, /8312|Citrine/);
  function recall(query, saved = summary, source = prior) {
    const leaf = { ...prior, id: "cccc3333", parentId: prior.id, summary: saved };
    const sessionManager = { getLeafEntry: () => leaf, getEntry: id => id === prior.id ? source : undefined };
    const messages = [{ role: "compactionSummary", summary: saved }, { role: "user", content: query }];
    return hooks.get("context")({ messages }, { sessionManager })?.messages.at(-2).content;
  }
  assert.match(recall("What station relay code?"), /Citrine-482/);
  assert.match(recall("What tunnel port?"), /8312/);
  assert.equal(recall("What station relay code?", summary.replace(/\d+ tasks/, "2 tasks")), undefined);
  assert.equal(recall("What tunnel port?", summary, { ...prior, summary: body.replace("8312", "8321") }), undefined);
});

test("tool output references stay within one summary request and never replace errors or changed output", () => {
  const text = "unmodified build output\n".repeat(30);
  const result = { role: "toolResult", toolName: "bash", content: [{ type: "text", text }] };
  const changed = { ...result, content: [{ type: "text", text: `${text}warning` }] };
  const error = { ...changed, isError: true };
  const original = [result, { ...result }, changed, error];
  const preparation = {
    messagesToSummarize: original, turnPrefixMessages: [result],
    fileOps: { read: new Set(), written: new Set(), edited: new Set() },
  };
  hooks.get("session_before_compact")({ preparation, branchEntries: [] });
  const [first, repeated, warning, failure] = preparation.messagesToSummarize;
  assert.equal(first.content[0].text, text);
  assert.match(repeated.content[0].text, /previous tool result/);
  assert.equal(original[1].content[0].text, text);
  assert.deepEqual([warning, failure], [changed, error]);
  assert.equal(preparation.turnPrefixMessages[0].content[0].text, text);
});

test("compaction leaves nested notes and unverified file tags alone", () => {
  const summary = "## Progress\n### Done\n- [x] build\n  " + "note ".repeat(1000)
    + "\n- [x] test\n### In Progress\nReview\n\n<read-files>\nexample\n</read-files>";
  assert.equal(prepare(summary, ["different"]).previousSummary, summary);
});
