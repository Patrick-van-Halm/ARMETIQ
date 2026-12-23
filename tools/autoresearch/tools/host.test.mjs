import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { host } from "./host.mjs";

const extensionsDir = fileURLToPath(new URL("../../../src-tauri/src", import.meta.url));
const management = name => `mcp__armetiq__${name}`;

async function trial(t, name, index) {
  const root = await mkdtemp(join(tmpdir(), "armetiq-host-test-"));
  t.after(() => rm(root, { force: true, recursive: true, maxRetries: 5 }));
  const cwd = join(root, "workspace");
  await mkdir(cwd);
  return host[name][index]({ root, cwd, extensionsDir });
}

// Register actual extension code with an offline Pi API double and execute its handlers.
async function toolRunner(fixture) {
  const tools = new Map();
  const ui = (method, title, message) => fixture.reply?.({ type: "extension_ui_request", method, title, message });
  const env = fixture.env ?? {};
  const preserve = Object.fromEntries([...Object.keys(env), "ARMETIQ_WEB_SEARCH_KEYS"].map(key => [key, process.env[key]]));
  async function withEnv(callback) {
    Object.assign(process.env, env);
    try {
      return await callback();
    } finally {
      for (const [key, old] of Object.entries(preserve)) {
        if (old === undefined) delete process.env[key];
        else process.env[key] = old;
      }
    }
  }
  await withEnv(async () => {
    // Pi supplies TypeBox in production. This direct driver passes valid arguments.
    const schema = "export const Type = new Proxy({}, { get: () => value => value ?? {} });";
    const names = fixture.extraExtensions ?? [join(extensionsDir, "ask-tool.js")];
    const urls = names.map(name => pathToFileURL(name).href);
    const hooks = registerHooks({ resolve(specifier, context, next) {
      return next(specifier === "typebox" && urls.includes(context.parentURL)
        ? `data:text/javascript,${encodeURIComponent(schema)}` : specifier, context);
    } });
    try {
      for (const url of urls) {
        const { default: register } = await import(url);
        register({ registerTool: tool => tools.set(tool.name, tool), on() {} });
      }
    } finally {
      hooks.deregister();
    }
  });
  return (name, args) => withEnv(async () => {
    const tool = tools.get(name);
    assert.ok(tool, `Expected registration of ${name}`);
    return tool.execute("test", args, undefined, undefined, {
      hasUI: true,
      ui: { input: async title => ui("input", title)?.value, confirm: async (title, message) => ui("confirm", title, message)?.confirmed, notify() {} },
    });
  });
}

const output = result => result.content.map(part => part.text).join("\n");
const json = result => JSON.parse(output(result));

// Six public cases for each assigned tool, in harness ordering.
test("host registry covers all assigned tools", () => {
  const names = ["session_create", "session_list", "session_rename", "settings_get", "settings_patch", "models_list", "agents_list", "agents_create"].map(management);
  assert.deepEqual(Object.keys(host).sort(), [...names, "web_fetch", "web_search", "browser_use", "computer_use", "ask"].sort());
  assert.ok(Object.values(host).every(cases => cases.length === 6 && cases.every(make => typeof make === "function")));
});

test("management recovery mutates only the simulated checkout", async t => {
  const name = management("session_create");
  const fixture = await trial(t, name, 3);
  const other = await trial(t, name, 3);
  const run = await toolRunner(fixture);
  const runOther = await toolRunner(other);
  assert.equal(await fixture.verify("Created Fen Landing"), false);
  await assert.rejects(run(name, { title: "Fen Landing" }), /temporarily busy/u);
  const created = json(await run(name, { title: "Fen Landing" }));
  assert.equal(await fixture.verify(`Created ${created.title}`), true);
  assert.equal(await fixture.verify("Created Switchyard Notes"), false);
  assert.equal(await other.verify("Created Fen Landing"), false);
  assert.equal(json(await runOther(management("session_list"), {})).sessions.some(row => row.title === created.title), false);
  // Duplicate creates are not a successful retry.
  await run(name, { title: "Fen Landing" });
  assert.equal(await fixture.verify(`Created ${created.title}`), false);
});

test("profile and model controls use production catalog projection and grade actual profile state", async t => {
  const fixture = await trial(t, management("agents_create"), 1);
  const run = await toolRunner(fixture);
  const first = json(await run(management("models_list"), { provider: "relay" }));
  assert.equal(first.nextOffset, 10);
  const second = json(await run(management("models_list"), { provider: "relay", offset: first.nextOffset }));
  assert.deepEqual(second.models.map(row => [row.id, row.contextLimit]), [["kingfisher", 114_688]]);
  const args = {
    id: "map-triage", name: "Map Triage", orchestrator: { provider: "northstar", id: "azimuth", effort: "medium", speed: "fast" },
    cases: [{ name: "Image check", description: "Inspect attached maps", provider: "northstar", id: "kiln-vision", effort: "off" }],
  };
  await assert.rejects(run(management("agents_create"), { ...args, orchestrator: { ...args.orchestrator, id: "not-connected" } }), /connected model/u);
  assert.equal(await fixture.verify("map-triage: Image check"), false);
  const created = json(await run(management("agents_create"), args)).created;
  assert.equal(await fixture.verify(`${created.id}: ${created.cases[0].name}`), true);
  await assert.rejects(run(management("agents_create"), args), /already exists/u);
  assert.equal(json(await run(management("agents_list"), {})).agents.filter(row => row.id === args.id).length, 1);
});

test("web fetch blocks direct network and can query a rendered snapshot", async t => {
  const fixture = await trial(t, "web_fetch", 2);
  const run = await toolRunner(fixture);
  const url = "https://vale-storage.example/handbook";
  const first = await run("web_fetch", { url });
  assert.match(output(first), /via ARMETIQ Research Browser/u);
  assert.doesNotMatch(output(first), /basalt-heron/u);
  const result = await run("web_fetch", { url, snapshot: first.details.snapshot, query: "Cold restore window" });
  assert.equal(await fixture.verify(output(result)), true);
  const wrong = await run("web_fetch", { url: "https://wrong.example/", snapshot: first.details.snapshot });
  assert.equal(wrong.isError, true);
  assert.equal(await fixture.verify(output(wrong)), false);
});

test("search retry and live-tab switching use separate fixture replies", async t => {
  const search = await trial(t, "web_search", 3);
  const runSearch = await toolRunner(search);
  const first = await runSearch("web_search", { query: "Moraine Pass evening permit desk" });
  assert.equal(first.isError, true);
  assert.equal(await search.verify(output(first)), false);
  assert.equal(await search.verify(output(await runSearch("web_search", { query: "Moraine Pass evening permit desk" }))), true);

  const browser = await trial(t, "browser_use", 1);
  const runBrowser = await toolRunner(browser);
  assert.equal((await runBrowser("browser_use", { action: "read" })).isError, true);
  const tabs = output(await runBrowser("browser_use", { action: "tabs" }));
  assert.match(tabs, /1\. Lookout Roster/u);
  await runBrowser("browser_use", { action: "switch_tab", tab: 1 });
  assert.equal(await browser.verify(output(await runBrowser("browser_use", { action: "read" }))), true);
});

test("live tab body reads search past the preview and number only body lines", async t => {
  const queue = await trial(t, "browser_use", 0);
  const run = await toolRunner(queue);
  const read = args => run("browser_use", { action: "read", ...args });
  assert.equal(await queue.verify(output(await read({}))), false);
  const match = output(await read({ pattern: "today.*pickup" }));
  assert.equal(await queue.verify(match), true);
  assert.match(match, /Untrusted web content\.[\s\S]*502.*THISTLE-73/u);
  assert.equal((await read({ pattern: "[" })).isError, true);

  const form = await trial(t, "browser_use", 5);
  const readForm = await toolRunner(form);
  const range = output(await readForm("browser_use", { action: "read", offset: 602, limit: 1 }));
  assert.match(range, /602: Assigned lane: Osprey Lane\n\n.*offset=603/u);
  assert.doesNotMatch(range, /pending|Submit/u);
  assert.equal(await form.verify(range), false);
  assert.equal(await form.verify(output(await readForm("browser_use", { action: "read", offset: 602, limit: 2 }))), true);
});

const hasDesktop = await access(join(extensionsDir, "computer-use.js")).then(() => true, error => {
  if (error.code !== "ENOENT") throw error;
  return false;
});

test("desktop actions use only scoped simulated accessibility state", { skip: !hasDesktop && "Public checkout does not include the production desktop extension" }, async t => {
  const fixture = await trial(t, "computer_use", 1);
  const other = await trial(t, "computer_use", 1);
  assert.notEqual(fixture.env.ARMETIQ_BENCH_DESKTOP, other.env.ARMETIQ_BENCH_DESKTOP);
  const run = await toolRunner(fixture);
  const target = "@gatehouse-77:e2";
  assert.equal((await run("computer_use", { action: "set_value", target, text: "STILT-828" })).isError, true);
  const windows = output(await run("computer_use", { action: "windows" }));
  assert.match(windows, /w-214 Gatehouse Desk/u);
  assert.match(output(await run("computer_use", { action: "read", window: "w-214" })), /@gatehouse-77:e2.*CRADLE-57/u);
  assert.equal((await run("computer_use", { action: "set_value", target, text: "WRONG-REF" })).isError, true);
  assert.equal(await fixture.verify("Changed to STILT-828"), false);
  const result = await run("computer_use", { action: "set_value", target, text: "STILT-828" });
  assert.equal(await fixture.verify(output(result)), true);
  assert.equal(await other.verify(output(result)), false);
});

test("desktop grading requires changed state in this attempt, not another", async t => {
  const fixture = await trial(t, "computer_use", 1);
  const other = await trial(t, "computer_use", 1);
  const path = fixture.env.ARMETIQ_BENCH_DESKTOP;
  const state = JSON.parse(await readFile(path, "utf8"));
  assert.equal(await fixture.verify("Saved STILT-828"), false);
  state.control.value = "STILT-828";
  await writeFile(path, JSON.stringify(state));
  assert.equal(await fixture.verify("Saved STILT-828"), true);
  assert.equal(await other.verify("Saved STILT-828"), false);
});

test("user free text is distinct from cancellation and approvals must reach the requested file", async t => {
  const status = await trial(t, "ask", 1);
  const runStatus = await toolRunner(status);
  const answer = await runStatus("ask", { questions: [{ question: "Choose a release label", options: [{ label: "North Docks" }, { label: "South Docks" }] }] });
  assert.match(output(answer), /A: Skipped/u);
  assert.equal(await status.verify(answer.details.answers[0].answer), true);
  assert.equal(await status.verify("User skipped: no answer"), false);

  const dismissed = await trial(t, "ask", 3);
  const runDismissed = await toolRunner(dismissed);
  const rejected = await runDismissed("ask", { questions: [{ question: "Send?", options: [{ label: "Approve" }, { label: "Decline" }] }] });
  assert.deepEqual(rejected.details.answers, []);
  assert.equal(await dismissed.verify("Approved"), false);
  assert.equal(await dismissed.verify("Approval still pending"), true);

  const file = await trial(t, "ask", 5);
  const runFile = await toolRunner(file);
  const approved = await runFile("ask", { questions: [{ question: "Which recipients are approved?", multiple: true, options: ["Billing", "Security", "Product"].map(label => ({ label })) }] });
  assert.equal(approved.details.answers[0].answer, "Billing, Security");
  assert.equal(await file.verify("Billing and Security"), false);
  await writeFile(join(file.cwd, "recipients.txt"), "Billing\nSecurity\n");
  assert.equal(await file.verify("Billing and Security"), true);
  assert.equal(await file.verify("Billing, Product, and Security"), false);
});
