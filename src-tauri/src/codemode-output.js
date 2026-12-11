// Codemode prints a returned value as compact JSON, so file text arrives with every newline and quote
// escaped, inside Promise.allSettled records and bash result objects. A completed script's output is
// rewritten as plain text with one header per item; short structured values stay compact JSON.
import { redactTranscriptText, redactTranscriptValue } from "./transcript-redaction.js";

const completed = /^Script completed\nWall time [\d.]+ seconds\nOutput:\n\n?/;

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Settled records become their value or error, and bash results their output and non-zero exit.
function unwrap(value) {
  if (Array.isArray(value)) return value.map(unwrap);
  if (!isRecord(value)) return value;
  if (value.status === "fulfilled" && "value" in value) return unwrap(value.value);
  if (value.status === "rejected" && "reason" in value) return `Error: ${typeof value.reason === "string" ? value.reason : JSON.stringify(value.reason)}`;
  if (typeof value.output === "string" && "exit_code" in value) {
    const exit = value.exit_code ? `Exit ${value.exit_code}\n` : "";
    const clipped = value.truncated ? `\n[Output clipped${value.full_output_path ? `; full log: ${value.full_output_path}` : ""}]` : "";
    return `${exit}${value.output}${clipped}`;
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unwrap(item)]));
}

const multiline = (value) => typeof value === "string" ? value.includes("\n")
  : Array.isArray(value) ? value.some(multiline) : isRecord(value) && Object.values(value).some(multiline);

function render(value) {
  if (typeof value === "string") return value.replace(/\n$/, "");
  if (!multiline(value)) return JSON.stringify(value);
  const entries = Array.isArray(value) ? value.map((item, index) => [`[${index}]`, item]) : Object.entries(value);
  return entries.map(([key, item]) => `==> ${key} <==\n${render(item)}`).join("\n");
}

// A script that returns whole files floods the context. Long output is clipped per section, so each
// item keeps its start, and the full text is saved for a follow-up read.
const scriptChars = 8_000;
const sectionFloor = 600;
export function clipScriptOutput(text, save, budget = scriptChars) {
  if (text.length <= budget) return text;
  const sections = text.split(/\n(?===> )/);
  const share = Math.max(sectionFloor, Math.floor(budget / sections.length));
  const path = save(text);
  let nextLine = 1;
  const clipped = sections.map((section) => {
    const firstLine = nextLine;
    nextLine += section.split("\n").length;
    if (section.length <= share) return section;
    const cut = section.lastIndexOf("\n", share);
    const end = cut > share / 2 ? cut : share;
    const preview = section.slice(0, end);
    const offset = firstLine + preview.split("\n").length - (section[end] === "\n" ? 0 : 1);
    return `${preview}\n[… ${section.length - end} more characters${path ? `; saved log offset=${offset}` : ""}]`;
  });
  const recovery = path ? `Full output: ${path}. Read the saved log at the indicated offset with a small limit instead of repeating the calls.` : "Script output clipped.";
  return `${clipped.join("\n")}\n[${recovery} To avoid clipping, select the needed lines or fields before return or text().]`;
}

/** The plain-text form of a codemode result, or undefined to keep Pi's own text. */
export function plainCodemodeResult(text) {
  const header = completed.exec(text);
  if (!header) return undefined;
  const body = text.slice(header[0].length);
  if (!body.trim()) return "Script completed with no output.";
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    return redactTranscriptText(body);
  }
  return render(unwrap(redactTranscriptValue(value)));
}
