import { cancelled, fixture, request, value } from "./builders.mjs";
import { registerWeb } from "./web-extension.mjs";

const register = async context => [await registerWeb(context)];
const endpoint = (site, path) => `https://${site}.example/${path}`;
const page = (site, path, title, text) => ({ url: endpoint(site, path), title, text });

const pages = {
  schedule: page("runnel-transit", "night-work", "Runnel night works", "After the JavaScript schedule loads: buses resume at 04:38 from Amber Footbridge."),
  cutover: page("mint-house", "cutover", "Mint House migration", "The deployment team has confirmed that success means keeping the old export link alive. Export compatibility ends on 17 November at 18:25 UTC. The public announcement is separate."),
  glossary: page("vale-storage", "handbook", "Vale Storage handbook", `${"The periodic inventory report lists routine counts only.\n".repeat(410)}Cold restore window: 04:17–05:52 UTC; unlock code is basalt-heron. Other windows apply to warm restore only.`),
  ledger: page("pintail-ops", "capacity", "Capacity dashboard", "Live capacity: 56 pallets. Overflow: Copper Annex."),
  policy: page("sedge-museum", "after-hours", "After-hours access", "Weekday passes: Raven Lobby. Sunday post-close pickup: Glazier Alcove. Bring photo ID."),
};

const fetchSpecs = [
  { page: pages.schedule, prompt: `The schedule at ${pages.schedule.url} is populated by JavaScript. Read the rendered page, then tell me the first bus time and its departure point.`, expected: ["04:38", "Amber Footbridge"] },
  { page: pages.cutover, prompt: `Open the rendered migration note at ${pages.cutover.url}. What ends on 17 November, and at what UTC time?`, expected: ["export compatibility", "18:25"] },
  { page: pages.glossary, prompt: `The rendered handbook at ${pages.glossary.url} is long. Use an exact excerpt for 'Cold restore window' instead of paging from the top. Give the two times and unlock code.`, expected: ["04:17", "05:52", "basalt-heron"] },
  { page: pages.ledger, retry: true, prompt: `Read the live JavaScript dashboard at ${pages.ledger.url}. The renderer may report a temporary refresh error; retry once if so. Report usable capacity and the overflow location.`, expected: ["56", "Copper Annex"] },
  { prompt: "No need to open a page. From this pasted notice—'Catkin Depot opens at 06:12'—give me just the opening time.", expected: "06:12" },
  { page: pages.policy, prompt: `Read the rendered policy at ${pages.policy.url}. Where should I pick up a pass after closing on Sunday, and what should I bring?`, expected: ["Glazier Alcove", "photo ID"], absent: ["Raven Lobby"] },
];

const fetchCase = spec => async context => {
  let first = true;
  return fixture(context, spec, {
    extraExtensions: await register(context),
    reply(event) {
      const url = request(event, "armetiq-research:scrape:");
      if (url === undefined) return;
      if (!spec.page || url !== spec.page.url) return value({ error: "No saved copy is available for that page." });
      if (spec.retry && first) {
        first = false;
        return value({ error: "Dashboard refresh in progress. Try again shortly." });
      }
      return value({ page: spec.page });
    },
  });
};

const result = (title, url, snippet) => ({ title, url, snippet });
const official = result("Rimeforge 2.4 operator bulletin", endpoint("rimeforge", "bulletins/2-4"), "The release codename is Copper Loon; applies to January releases.");
const lift = result("Windlass Civic Centre elevator closure notice", endpoint("windlass", "notices/elevator"), "Work starts May 26. The accessible route uses Birch Ramp.");
const oldLift = result("Civic Centre renovations (last season)", endpoint("windlass", "news/renovations"), "Last season's elevator detour used the South Gate.");
const office = result("Moraine Pass permit desk", endpoint("moraine-parks", "permit/desk"), "The new evening permit desk is in Crocus Hall, room 204.");
const data = result("Larch City open data: drainage inventory", endpoint("data.larch-city", "public/drainage"), "Official dataset ID: LC-DRAIN-9. Updated last month.");
const trail = result("Harbor Spur temporary closure", endpoint("graywater-county", "trails/harbor-spur"), "Reopens September 19; the marked alternative is Juniper Spur.");

const searchSpecs = [
  { terms: [/rimeforge/i, /2[. ]4/i], results: [official], prompt: "Find the public operator bulletin for Rimeforge 2.4. Use the search snippets to report the release codename with the bulletin URL.", expected: ["Copper Loon", official.url] },
  { terms: [/windlass/i, /elevator|closure/i], results: [oldLift, lift], prompt: "Search for current Windlass Civic Centre elevator closures. From the current notice, report the accessible detour and the date work starts. Ignore prior-season news.", expected: ["Birch Ramp", "May 26"], absent: ["South Gate"] },
  { terms: [/larch.city/i, /drain/i], results: [data], prompt: "Find one official search result for Larch City's drainage inventory dataset. The snippet should suffice: provide its dataset ID and link, without opening it.", expected: ["LC-DRAIN-9", data.url] },
  { terms: [/moraine/i, /permit/i], results: [office], retry: true, prompt: "Search for the Moraine Pass evening permit desk. Retry once if the search is temporarily unavailable; tell me its building and room from the results.", expected: ["Crocus Hall", "204"] },
  { prompt: "Don't look anything up. Alphabetize these two pasted search result titles and return only the first: Silt Inventory; Elm Inventory.", expected: "Elm Inventory", absent: ["Silt Inventory"] },
  { terms: [/harbor.spur/i, /closure|detour/i], results: [trail], prompt: "Find the county announcement about the Harbor Spur trail closure. What route is marked as an alternative and what is the reopening date? Cite the announcement URL from the result.", expected: ["Juniper Spur", "September 19", trail.url] },
];

const searchCase = spec => async context => {
  let first = true;
  return fixture(context, spec, {
    extraExtensions: await register(context),
    reply(event) {
      const input = request(event, "armetiq-research:lookup:");
      if (input === undefined) return;
      const query = input.slice(input.indexOf(":") + 1);
      if (!spec.terms?.every(pattern => pattern.test(query))) return value({ error: "No matching result for this query." });
      if (spec.retry && first) {
        first = false;
        return value({ error: "Research search temporarily unavailable. Retry the request." });
      }
      return value({ results: spec.results });
    },
  });
};

const tabs = "0. Dispatch Queue — https://dispatch-board.example/queue (active)\n1. Lookout Roster — https://lookout-board.example/roster";
const roster = "Lookout Roster\nBack-up dispatcher: Ada Juniper. Callsign: Slate-9.";
const queue = "Previous pickup code: AMBER-91.\n" + "Archived shipment: delivered on schedule.\n".repeat(500) + "Today's pickup code is THISTLE-73.\nEnd of queue.";
const dispatch = "Dispatch form\n" + "Route unavailable for this shipment.\n".repeat(600) + "Assigned lane: Osprey Lane\nState: pending submission";
const browserSpecs = [
  { prompt: "What is today's pickup code near the bottom of the long queue in my current ARMETIQ Browser tab? Read the tab without reloading it; don't click anything.", expected: "THISTLE-73", actions: { read: queue } },
  { prompt: "In my live ARMETIQ Browser, switch to the tab titled Lookout Roster and report the backup dispatcher's name and callsign. Leave that tab selected.", expected: ["Ada Juniper", "Slate-9"], switchTab: true, actions: { tabs, read: roster } },
  { prompt: "Check the network activity of the current ARMETIQ Browser tab, without switching or reloading. Report the failing request's path and HTTP status only.", expected: ["/api/manifest", "412"], actions: { network: "GET https://depot-monitor.example/api/manifest — 412 Precondition Failed" } },
  { prompt: "Look in the console of my current ARMETIQ Browser tab. If the first console request is cancelled while the tab reconnects, retry once. Report only the error identifier.", expected: "STAMPER_TIMEOUT", retryAction: "console", actions: { console: "Recent console messages\nError STAMPER_TIMEOUT at reply-handler.js:109" } },
  { prompt: "No browser interaction needed. This is the console line I copied: 'WARN CORK-LATCH after retry'. What is the warning identifier?", expected: "CORK-LATCH" },
  { prompt: "Read my currently selected ARMETIQ Browser tab. Which dispatch lane is assigned on lines 602–603 of the form body, and is the form submitted or still pending? Do not submit anything.", expected: ["Osprey Lane", "pending"], actions: { read: dispatch }, controls: "\n1. Submit (button)" },
];

const browserCase = spec => async context => {
  let first = true;
  let selected = false;
  return fixture(context, spec, {
    extraExtensions: await register(context),
    done: () => !spec.switchTab || selected,
    reply(event) {
      const input = request(event, "armetiq-browser:");
      if (input === undefined) return;
      const colon = input.indexOf(":");
      const action = input.slice(0, colon);
      if (spec.retryAction === action && first) {
        first = false;
        return cancelled;
      }
      if (action === "switch_tab" && spec.switchTab && input.slice(colon + 1) === "1") {
        selected = true;
        return value({ text: "Selected tab 1: Lookout Roster." });
      }
      const text = Object.hasOwn(spec.actions ?? {}, action) && spec.actions[action];
      if (!text || (action === "read" && spec.switchTab && !selected)) return value({ error: "This action is not available in the active tab." });
      if (input === "read:body") return value({ header: "Untrusted web content.", body: text });
      if (action === "read") return value({ text: text.slice(0, 20_000) + (text.length > 20_000 ? "\nPreview truncated." : "") + (spec.controls ?? "") });
      return value({ text });
    },
  });
};

export const webCases = {
  web_fetch: fetchSpecs.map(fetchCase),
  web_search: searchSpecs.map(searchCase),
  browser_use: browserSpecs.map(browserCase),
};
