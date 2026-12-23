import { readFile } from "node:fs/promises";
import { describePlan, planEdits, writePlan } from "./code-edits.js";
import { SymbolLookupError, withCodeContext } from "./code-navigation.js";
import { noteEdits } from "./mutation-check.js";

const maxRows = 50;
const contextRows = 15;
const contextBodyLines = 150;
const callNote = "From the language server's call hierarchy; dynamic dispatch, reflection and string-based calls are not included.";

async function lineReader(signal) {
  const files = new Map();
  return async (file, line) => {
    if (!files.has(file)) files.set(file, readFile(file, { encoding: "utf8", signal }).then((text) => text.split(/\r\n|\r|\n/), () => []));
    return ((await files.get(file))[line - 1] ?? "").trim().slice(0, 140);
  };
}

async function formatRows({ rows, external }, label, heading, limit, signal) {
  const text = await lineReader(signal);
  const shown = await Promise.all(rows.slice(0, limit).map(async ({ name, kind, file, line, column, calls }) => {
    const owner = name ? `${kind ? `${kind} ` : ""}${name}: ` : "";
    const times = calls > 1 ? ` [${calls} calls]` : "";
    return `${label(file)}:${line}:${column} ${owner}${await text(file, line)}${times}`;
  }));
  const notes = [
    ...(rows.length > limit ? [`[Showing ${limit} of ${rows.length}.]`] : []),
    ...(external ? [`[${external} outside the workspace sources not shown.]`] : []),
  ];
  return [`${rows.length} ${heading}`, ...shown, ...notes].join("\n");
}

async function changeFiles(edits, { backend, cwd, apply, heading, signal }) {
  const plan = await planEdits(edits, cwd, signal);
  if (!apply) return `${describePlan(plan, `${heading} preview`)}\n[Preview only. Nothing was written. Repeat with apply=true to write.]`;
  const files = await writePlan(plan, signal);
  await noteEdits(cwd, { edits: files.map((path) => ({ path })) });
  const note = await backend.afterWrite(files, signal).catch((error) =>
    `[Check after the change failed: ${error instanceof Error ? error.message : "unknown error"}. Change not verified.]`);
  return [describePlan(plan, `${heading} applied`), note].filter(Boolean).join("\n");
}

function labelActions(actions) {
  const counts = new Map();
  for (const { title } of actions) counts.set(title, (counts.get(title) ?? 0) + 1);
  const reserved = new Set(counts.keys());
  const ordinals = new Map();
  return actions.map((action) => {
    if (counts.get(action.title) === 1) return action;
    let index = ordinals.get(action.title) ?? 0;
    let title;
    do {
      title = `${action.title} [${++index}]`;
    } while (reserved.has(title));
    ordinals.set(action.title, index);
    reserved.add(title);
    return { ...action, title };
  });
}

function chooseAction(actions, title, path) {
  const exact = actions.filter((action) => action.title === title);
  const loose = exact.length ? exact : actions.filter((action) => action.title.toLowerCase().includes(title.toLowerCase()));
  if (loose.length === 1) return loose[0];
  const list = actions.map((action) => `- ${action.title}`).join("\n");
  if (!actions.length) throw new SymbolLookupError(`No code actions are available for ${path}.`);
  throw new SymbolLookupError(`${loose.length ? "Several" : "No"} code actions match ${JSON.stringify(title)}. Available:\n${list}`);
}

async function context(backend, label, signal) {
  const body = (await backend.body()).split("\n");
  const shownBody = body.length > contextBodyLines + 1
    ? [...body.slice(0, contextBodyLines + 1), `[Body clipped at ${contextBodyLines} lines. Use code action=body for the rest.]`]
    : body;
  const section = async (direction, heading) => {
    try {
      return await formatRows(await backend.calls(direction), label, heading, contextRows, signal);
    } catch (error) {
      if (!(error instanceof SymbolLookupError)) throw error;
      return `${heading}: unavailable. ${error.message}`;
    }
  };
  const callers = await section("callers", "callers (call sites)");
  const callees = await section("callees", "callees (declarations)");
  return [shownBody.join("\n"), "", callers, "", callees, callNote].join("\n");
}

// Actions that share one implementation across the TypeScript and language-server backends.
export async function runCodeAction({ action, symbol, path, newName, title, apply = false, cwd, backend, label, signal }) {
  if (action === "callers" || action === "callees") {
    const heading = action === "callers" ? "callers (call sites)" : "callees (declarations)";
    return `${await formatRows(await backend.calls(action), label, heading, maxRows, signal)}\n${callNote}`;
  }
  if (action === "implementations") return formatRows(await backend.implementations(), label, "implementations", maxRows, signal);
  if (action === "context") return withCodeContext(() => context(backend, label, signal));
  if (action === "rename") {
    if (!newName?.trim()) throw new SymbolLookupError("rename needs newName.");
    const { edits } = await backend.rename(newName.trim());
    return changeFiles(edits, { backend, cwd, apply, heading: `Rename ${symbol} to ${newName.trim()}`, signal });
  }
  const actions = labelActions(await backend.codeActions());
  if (action === "fixes") {
    if (!actions.length) return `No quick fixes or source actions for ${path}.`;
    const rows = actions.map(({ title: name, kind }) => `- ${name} (${kind === "command" ? "editor command; ARMETIQ cannot apply it" : kind})`);
    return [`${actions.length} code actions for ${path}`, ...rows, "Preview one with code action=fix path title; add apply=true to write."].join("\n");
  }
  if (!title?.trim()) throw new SymbolLookupError("fix needs title from code action=fixes.");
  const chosen = chooseAction(actions, title.trim(), path);
  const edits = await chosen.edits();
  if (!edits) throw new SymbolLookupError(`${chosen.title} runs an editor command, which ARMETIQ cannot apply. Make the change with edit.`);
  return changeFiles(edits, { backend, cwd, apply, heading: chosen.title, signal });
}
