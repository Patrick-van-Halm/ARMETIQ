import { tmpdir } from "node:os";
import { AcpConnection } from "./acp-connection.js";

// Claude Code answers a prompt of exactly "/usage" locally, without the model, and
// claude-agent-acp renders the result as Markdown lines such as
// "**5-hour limit** — **42%** · Resets Dec 9, 5:40 PM GMT+1".
const limitLine = /^\*\*(.+?)\*\* — \*\*(\d+(?:\.\d+)?)%\*\*(?: · Resets (.+))?$/;
const resetText = /^([a-z]{3}) (\d{1,2}), (\d{1,2}):(\d{2})\s*([ap])m(?:\s+(?:GMT|UTC)(?:([+-])(\d{1,2})(?::(\d{2}))?)?)?/i;
const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const DAY = 86_400_000;

// The reset in the agent's time zone. A GMT offset is exact; other zone names are this machine's.
function resetTime(text, now) {
  const match = text?.trim().match(resetText);
  if (!match) return null;
  const [, monthName, day, hours, minutes, meridiem, sign, offsetHours, offsetMinutes = "0"] = match;
  const month = months.indexOf(monthName.toLowerCase());
  if (month < 0) return null;
  const hour = (Number(hours) % 12) + (meridiem.toLowerCase() === "p" ? 12 : 0);
  const at = (year) => {
    if (!sign && !/GMT|UTC/i.test(text)) return new Date(year, month, Number(day), hour, Number(minutes)).getTime();
    const offset = sign ? (sign === "-" ? -1 : 1) * (Number(offsetHours) * 60 + Number(offsetMinutes)) : 0;
    return Date.UTC(year, month, Number(day), hour, Number(minutes)) - offset * 60_000;
  };
  const year = new Date(now).getFullYear();
  // A reset never lies far in the past, so a date that looks past belongs to next year.
  const reset = at(year);
  return reset < now - DAY ? at(year + 1) : reset;
}

export function parseClaudeUsage(markdown, now = Date.now()) {
  const windows = [];
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.trim().match(limitLine);
    if (!match) continue;
    const [, label, percent, reset] = match;
    windows.push({ label: label.replace(/\\(.)/g, "$1"), usedPercent: Number(percent), resetsAt: resetTime(reset, now) });
  }
  if (!windows.length) return null;
  const plan = markdown.match(/^> Claude (.+) subscription usage$/m)?.[1]?.replace(/\\(.)/g, "$1") ?? null;
  return { plan, windows };
}

// Runs "/usage" in a short-lived session of its own, so it never enters a conversation.
export async function fetchClaudeUsage(launch, signal) {
  const { command, args, env } = await launch(signal);
  signal.throwIfAborted();
  // A neutral folder keeps these sessions out of the workspace's Claude Code history.
  const cwd = tmpdir();
  const connection = new AcpConnection({ command, args, env, cwd });
  const stop = () => connection.close();
  signal.addEventListener("abort", stop, { once: true });
  try {
    await connection.duringStartup(signal, () => connection.initialize());
    const { sessionId } = await connection.duringStartup(signal, () =>
      connection.request("session/new", { cwd, mcpServers: [] }));
    let text = "";
    connection.listen(sessionId, (update) => {
      if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") text += update.content.text;
    });
    await connection.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "/usage" }] });
    return parseClaudeUsage(text);
  } finally {
    signal.removeEventListener("abort", stop);
    connection.close();
  }
}
