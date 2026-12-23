import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compile } from "html-to-text";

// Wikipedia contributors, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/).
// Only paragraph text is replayed. Each report links to its attributed revision.
const wiki = {
  apollo: {
    revision: 1391145865,
    hash: "75ce461b9909c05a5a5d846ca2eda69af3f3b21ec40af92e30e094dfcb899245",
    probes: [
      ["What crewed program immediately preceded Apollo after Mercury?", "Gemini"],
      ["Where did Luna 15 crash? Give the Latin place name.", "Mare Crisium"],
      ["Which numbered landing site was selected? Answer Site N.", "Site 2"],
      ["Of the two recurring descent alarm numbers, which was larger?", "1202"],
      ["What two-word name did Armstrong give the landing location in his radio call?", "Tranquility Base"],
      ["When was Eagle's hatch closed after the moonwalk? HH:MM:SS.", "05:11:13"],
      ["Which program directly followed P65 on the actual re-entry?", "P67"],
      ["When were Columbia's drogue parachutes deployed? HH:MM UTC.", "16:44 UTC"],
      ["Which two words followed Kennedy's speech on the Mission Control screen?", "TASK ACCOMPLISHED"],
    ],
  },
  panama: {
    revision: 1391514190,
    hash: "e27b81de4f506ebb14899132ba04f1afe1fa708ce368fcafe3c37f7466e5793e",
    probes: [
      ["What river was dammed to create Gatun Lake? Include River.", "Chagres River"],
      ["By 2012, more than how many vessels had passed through? Give digits.", "815,000"],
      ["Which French diplomat drove the first French construction attempt? Full name.", "Ferdinand de Lesseps"],
      ["Who signed the 1977 treaty for Panama? First and last name.", "Omar Torrijos"],
      ["What minimum width did the US Navy request in 1908? Answer N m.", "36 m"],
      ["What was the old toll per loaded container just before April 2016? Answer US$N.", "US$74"],
      ["Which Hong Kong-based group won Nicaragua's 2013 concession? Include Group.", "HKND Group"],
      ["How many ships were permitted per day in January 2024? Answer N ships.", "24 ships"],
      ["What was Gatun Lake's raised maximum level? Answer in metres as N.N m.", "27.1 m"],
    ],
  },
};

const paragraphs = compile({
  wordwrap: false,
  baseElements: { selectors: ["p"], returnDomByDefault: false },
  selectors: [{ selector: "a", format: "inline" }, { selector: "sup", format: "skip" }],
});

export async function fetchSource(url) {
  const response = await fetch(url, {
    headers: { "user-agent": "ARMETIQ-Compaction-Eval/1.0 (local research)" },
    redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  assert.ok(response.ok, `Source unavailable: HTTP ${response.status}`);
  return response.text();
}

export function digest(text) {
  return createHash("sha256").update(text).digest("hex");
}

export async function wikiSource(name) {
  const { revision, hash, probes } = wiki[name];
  // aislop-ignore-next-line ai-slop/hardcoded-url -- Use the fixed public archive for the pinned benchmark revisions.
  const url = `https://en.wikipedia.org/w/api.php?action=parse&oldid=${revision}&prop=text&format=json`;
  const { parse } = JSON.parse(await fetchSource(url));
  assert.equal(parse.revid, revision);
  const text = paragraphs(parse.text["*"]);
  assert.equal(digest(text), hash, "Wikipedia paragraph text changed; review before rerunning");
  // aislop-ignore-next-line ai-slop/hardcoded-url -- Attribution must link to the exact Wikipedia revision.
  return { text, probes, source: { title: parse.title, url: `https://en.wikipedia.org/w/index.php?oldid=${revision}`,
    hash, attribution: "Wikipedia contributors, CC BY-SA 4.0; paragraph excerpts" } };
}

// Public Ubuntu IRC archive. Pin the original log, not a copy of user messages in Git.
const irc = {
  support: {
    // aislop-ignore-next-line ai-slop/hardcoded-url -- Public source of the checksum-pinned support fixture.
    url: "https://irclogs.ubuntu.com/2012/04/26/%23ubuntu.txt",
    hash: "dadba5fc40dbb6953461f672f85313d3637283b2de79b8395ca591238a03346d",
    ranges: [[700, 1299], [4900, 5499], [9300, 9899]],
    probes: [
      ["Which Ubuntu flavour did the Conky questioner use?", "Xubuntu"],
      ["What config file was suggested in the user's home, including the tilde?", "~/.conkyrc"],
      ["What exact sample command allowed trying different Conky configurations without renaming?", "conky -c name_of_conky_file"],
      ["What filesystem was mounted on / in the pasted df row?", "/dev/sda5"],
      ["How much space did Available show in that row including its unit?", "1.6G"],
      ["What percentage did Use% show?", "83%"],
      ["Which port had the USB enumeration error? Answer port N.", "port 8"],
      ["Which exact BIOS setting was suggested for the keyboard?", "emulate legacy usb keyboard"],
      ["What exact keyboard and mouse BIOS setting did the questioner actually find?", "Support keyboard and mouse ONLY"],
    ],
  },
  meeting: {
    // aislop-ignore-next-line ai-slop/hardcoded-url -- Public source of the checksum-pinned meeting fixture.
    url: "https://irclogs.ubuntu.com/2012/04/25/%23ubuntu-meeting.txt",
    hash: "4dd1170a97a52bbafc4bfbf7241da0cd1f87dce16cddcadd3df6670b6710e8ac",
    ranges: [[1, 267], [268, 459], [460, 683]],
    probes: [
      ["How many contributors were reported at the Ubuntu QA meeting? Answer N contributors.", "108 contributors"],
      ["How many results were reported at that point? Answer N results.", "1187 results"],
      ["Which application was suspected of the KDE dist-upgrade notification bug?", "muon"],
      ["Which ampersand abbreviation was given alongside the forums IRC channel for between-meeting discussion?", "FH&F"],
      ["Which group was to discuss archiving outdated information? Two words starting with wider.", "wider community"],
      ["How many people were proposed to each edit a wiki page per month? Answer N people.", "10 people"],
      ["What calendar was suggested for major community discussions? Two words.", "fridge calendar"],
      ["Which release was targeted after the ubiquity deadline was missed?", "12.10"],
      ["Which browser was the subject of the private-message follow-up action?", "firefox"],
    ],
  },
};

function redact(line, aliases) {
  return line.replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[\da-f]{0,4}:[\da-f:]*:[\da-f:]+\b/gi, "[redacted]")
    .replace(/[\w|{}^~-]+/g, word => aliases.get(word.toLowerCase()) ?? word)
    .replace(/\/home\/[^/\s]+/g, "/home/user");
}

export async function replaySource(name) {
  if (Object.hasOwn(wiki, name)) {
    const { text, ...data } = await wikiSource(name);
    const a = text.indexOf("\n\n", Math.floor(text.length / 3));
    const b = text.indexOf("\n\n", Math.floor(2 * text.length / 3));
    return { ...data, sections: [text.slice(0, a), text.slice(a, b), text.slice(b)] };
  }
  assert.ok(Object.hasOwn(irc, name), "Choose apollo, panama, support or meeting");
  const { url, hash, ranges, probes } = irc[name];
  const raw = await fetchSource(url);
  assert.equal(digest(raw), hash, "Public IRC archive changed");
  const lines = raw.split("\n");
  const aliases = new Map();
  const parts = ranges.map(([start, end]) => lines.slice(start - 1, end).flatMap(line => {
    const match = /^\[(\d\d:\d\d)\] <([^>]+)> (.+)$/.exec(line);
    if (!match) return [];
    const key = match[2].toLowerCase();
    if (!aliases.has(key)) aliases.set(key, "P" + (aliases.size + 1));
    return [{ time: match[1], speaker: aliases.get(key), body: match[3] }];
  }));
  const sections = parts.map(rows => rows.map(({ time, speaker, body }) =>
    `[${time}] ${speaker}: ${redact(body, aliases)}`).join("\n"));
  return { sections, probes, source: { url, hash, ranges, messages: parts.map(rows => rows.length) } };
}
