// Finds a sibling session's saved conversation. Run directly (`session-source.js <session dir>`),
// it answers one session ID or desktop-authorized day request per stdin line for engines that reach the
// Windows session folder through an ARMETIQ server tunnel.
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxBytes = 64 * 1024 * 1024;

const isPlainDir = (dir) => lstat(dir).then(async (stat) => stat.isDirectory() && await realpath(dir) === dir, () => false);

// Looks in this checkout first, then in other checkouts' session storage.
async function sessionDir(storage, id) {
  const local = join(storage, id);
  if (await isPlainDir(local)) return local;
  const root = dirname(storage);
  for (const checkout of await readdir(root, { withFileTypes: true })) {
    const dir = join(root, checkout.name, id);
    if (checkout.isDirectory() && await isPlainDir(dir)) return dir;
  }
  throw new Error("Session isn't an open conversation.");
}

async function savedConversation(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  if (entries.some((entry) => entry.name === ".archived")) return { archived: true };
  const files = await Promise.all(entries.filter((entry) => entry.isFile() && extname(entry.name) === ".jsonl" && !entry.name.endsWith(".telemetry.jsonl")).map(async ({ name }) => {
    const path = join(dir, name);
    return { path, time: (await lstat(path)).mtimeMs };
  }));
  const path = files.sort((a, b) => b.time - a.time || b.path.localeCompare(a.path))[0]?.path;
  if (!path || await realpath(path) !== path) return {};
  return { path };
}

async function readFile(path, maxSize) {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxSize) throw new Error("Saved conversation exceeds the 64 MiB read limit.");
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

export async function conversationText(current, id) {
  if (!uuid.test(id) || id === basename(current)) throw new Error("Session isn't an open conversation.");
  const dir = await sessionDir(await realpath(dirname(current)), id);
  const { archived, path } = await savedConversation(dir);
  if (archived) throw new Error("Session is archived. Restore it before reading.");
  if (!path) throw new Error("Session has no saved conversation.");
  return readFile(path, maxBytes);
}

export function branchMessages(source) {
  const lines = source.trimEnd().split("\n");
  const parse = (line) => {
    try { return JSON.parse(line); } catch { return null; }
  };
  const header = parse(lines.shift());
  if (header?.type !== "session") throw new Error("Unrecognized saved conversation.");
  const entries = lines.map(parse).filter((entry) => entry && typeof entry === "object");
  if (header.version === 1) return entries.flatMap((entry, i) => entry.type === "message" ? [{ ...entry, id: `legacy-${i + 1}` }] : []);
  const byId = new Map(entries.filter(({ id }) => typeof id === "string").map((entry) => [entry.id, entry]));
  const ordered = [];
  for (let entry = entries.findLast(({ id }) => typeof id === "string"); entry;) {
    if (entry.type === "message") ordered.push(entry);
    byId.delete(entry.id);
    entry = byId.get(entry.parentId);
  }
  return ordered.reverse();
}

export const dayGrantError = "Send a message containing the standalone #yesterday mention while the conversation is idle to authorize day analytics.";

export function messageText(message) {
  return typeof message.content === "string" ? message.content : Array.isArray(message.content)
    ? message.content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n") : "";
}

export function dayGrant(branch) {
  for (let i = branch.length - 1; i >= 0; i--) {
    const { type, message } = branch[i];
    if (type !== "message" || message?.role !== "user") continue;
    const text = messageText(message);
    const footer = text.lastIndexOf("\n\n<armetiq_session_mentions>");
    if (footer < 0 || !text.slice(0, footer).split(/\s+/).includes("#yesterday")) continue;
    const grant = /\nDay grant: ([0-9a-f-]{36})\n<\/armetiq_session_mentions>/.exec(text.slice(footer))?.[1];
    if (grant) return grant;
  }
  return undefined;
}

async function grantedDay(current, token) {
  if (!uuid.test(token)) throw new Error(dayGrantError);
  try {
    const path = join(current, `.session-day-${token}.json`);
    if (!(await lstat(path)).isFile() || await realpath(path) !== path) throw new Error(dayGrantError);
    const day = JSON.parse(await readFile(path, 256));
    if (/^\d{4}-\d{2}-\d{2}$/.test(day.date) && Number.isSafeInteger(day.start)
        && Number.isSafeInteger(day.end) && day.end > day.start) return day;
  } catch (error) {
    throw new Error(dayGrantError, { cause: error });
  }
  throw new Error(dayGrantError);
}

const safeLabel = (label) => typeof label === "string" && /^[a-z0-9_-]{1,64}$/i.test(label);
const inDay = (time, day) => Number.isFinite(time) && time >= day.start && time < day.end;

function recordEvidence(summary, kind, label, time, ref) {
  summary.counts[kind]++;
  if (ref) summary.evidence.push({ time, text: `${label} [${ref}]` });
}

function summarizeDay(entries, session, day, summary) {
  const calls = new Map();
  const failed = new Map();
  let active = false;
  for (const { id, message } of entries) {
    const time = message?.timestamp;
    if (!inDay(time, day)) continue;
    if (!["user", "assistant", "toolResult"].includes(message.role)) continue;
    active = true;
    const evidence = (kind, label, previous) => recordEvidence(summary, kind, label, time,
      safeLabel(id) ? `#${session} ${id}${previous ? `; after ${previous}` : ""}` : undefined);
    if (message.role === "assistant") {
      if (message.stopReason === "error") evidence("assistantErrors", "Assistant error");
      if (message.stopReason === "aborted") evidence("aborted", "Aborted assistant response");
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part?.type !== "toolCall") continue;
        const name = safeLabel(part.name) ? part.name : "unknown tool";
        const key = JSON.stringify([name, part.arguments]);
        calls.set(part.id, { key, name });
        summary.counts.calls++;
        summary.tools.set(name, (summary.tools.get(name) ?? 0) + 1);
        if (failed.has(key)) {
          evidence("retries", `${name} retry`, failed.get(key));
          failed.delete(key);
        }
        if (name === "ask") evidence("asks", "Requested user input");
      }
    } else if (message.role === "toolResult") {
      const call = calls.get(message.toolCallId);
      calls.delete(message.toolCallId);
      if (message.isError !== true) continue;
      const name = call?.name ?? (safeLabel(message.toolName) ? message.toolName : "unknown tool");
      if (call) failed.set(call.key, safeLabel(id) ? id : undefined);
      evidence("toolErrors", `${name} failed`);
    }
  }
  return active;
}

const traceKinds = new Map([
  ["Retry scheduled", "engineRetries"],
  ["Summary retry started", "engineRetries"],
  ["Steering dispatch requested", "steers"],
  ["Stop requested", "stops"],
]);

async function summarizeTrace(path, session, day, summary) {
  const sidecar = `${path.slice(0, -".jsonl".length)}.telemetry.jsonl`;
  const stat = await lstat(sidecar).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat?.isFile() || await realpath(sidecar) !== sidecar) return false;
  const latest = new Map();
  for (const line of (await readFile(sidecar, maxBytes)).split("\n")) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (typeof row?.id === "string" && uuid.test(row.id)) latest.set(row.id, row);
  }
  let active = false;
  for (const { id, kind, name, startedAt } of latest.values()) {
    const count = traceKinds.get(name);
    if (kind !== "lifecycle" || !count || !inDay(startedAt, day)) continue;
    active = true;
    recordEvidence(summary, count, name, startedAt, `#${session} trace:${id}`);
  }
  return active;
}

export async function dayAnalytics(current, token, offset, limit, signal) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 0 || limit > 20) {
    throw new Error("Invalid analytics page.");
  }
  const storage = await realpath(dirname(current));
  const day = await grantedDay(join(storage, basename(current)), token);
  const root = dirname(storage);
  const checkouts = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory())
    .map(({ name }) => join(root, name)).filter((path) => path !== storage);
  const seen = new Set([basename(current)]);
  const summary = {
    sessions: 0, unreadable: 0, evidence: [], tools: new Map(),
    counts: { calls: 0, toolErrors: 0, assistantErrors: 0, retries: 0, engineRetries: 0, asks: 0, aborted: 0, steers: 0, stops: 0 },
  };
  for (const checkout of [storage, ...checkouts]) {
    for (const entry of await readdir(checkout, { withFileTypes: true })) {
      signal?.throwIfAborted();
      const id = entry.name;
      if (!entry.isDirectory() || !uuid.test(id) || seen.has(id)) continue;
      const dir = join(checkout, id);
      if (!await isPlainDir(dir)) continue;
      seen.add(id);
      try {
        const { path } = await savedConversation(dir);
        if (!path) continue;
        const active = summarizeDay(branchMessages(await readFile(path, maxBytes)), id, day, summary);
        if (active) summary.sessions++;
        if (await summarizeTrace(path, id, day, summary) && !active) summary.sessions++;
      } catch {
        summary.unreadable++;
      }
    }
  }
  const { calls, toolErrors, assistantErrors, retries, engineRetries, asks, aborted, steers, stops } = summary.counts;
  const tools = [...summary.tools].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const examples = summary.evidence.sort((a, b) => b.time - a.time || a.text.localeCompare(b.text));
  return [
    `${day.date} (desktop local time): ${summary.sessions} unarchived sessions with saved activity, excluding this conversation.`,
    `${calls} recorded top-level calls; ${toolErrors} tool failures; ${assistantErrors} assistant errors.`,
    `Retries: ${retries} repeats of failed calls with identical saved arguments; ${engineRetries} recorded engine retry events.`,
    `Interventions: ${asks} requests for user input, ${aborted} aborted assistant responses, ${steers} steering requests, ${stops} stop requests.`,
    ...(tools.length ? [`Calls by tool: ${tools.slice(0, 20).map(([name, count]) => `${name} ${count}`).join(", ")}${tools.length > 20 ? ", …" : ""}.`] : []),
    ...(summary.unreadable ? [`${summary.unreadable} saved conversations could not be checked; counts may be incomplete.`] : []),
    "Counts use this day's latest saved branch and recorded run telemetry. Nested calls and unsaved events are not counted.",
    ...examples.slice(offset, offset + limit).map(({ text }) => text),
    ...(limit > 0 && examples.length > offset + limit ? [`Next offset: ${offset + limit}`] : []),
  ].join("\n");
}

if (import.meta.main) {
  const current = process.argv[2];
  const { createInterface } = await import("node:readline");
  for await (const line of createInterface({ input: process.stdin })) {
    const request = line.trim();
    const day = /^day:([0-9a-f-]{36}):(\d+):(\d+)$/.exec(request);
    const result = day ? dayAnalytics(current, day[1], Number(day[2]), Number(day[3])) : conversationText(current, request);
    const answer = await result.then(
      (text) => ({ text }),
      (error) => ({ error: error?.code ? "Could not read that saved conversation." : error.message }),
    );
    process.stdout.write(`${JSON.stringify(answer)}\n`);
  }
}
