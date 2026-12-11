// Shell commands that only look something up, and the workspace tool that does the same job.
// Pipes, redirects and substitutions are left alone: they may filter output or run programs.
// Package-manager queries such as `npm pkg get` stay too: they resolve workspaces, and repo
// instructions may require them as evidence.
const unsafe = /[|<>`]|\$\(/;
const args = String.raw`(?:\s+[^\s;&|<>\x60$()]+)*\s*`;
const lookups = [
  [new RegExp(String.raw`^(?:cat|head|tail|nl|more|less|Get-Content|gc|sed\s+-n\s+\S+)${args}$`, "i"), "read"],
  [new RegExp(String.raw`^(?:ls|dir|Get-ChildItem|gci)${args}$`, "i"), "ls"],
  [new RegExp(String.raw`^(?:rg|grep|Select-String)${args}$`, "i"), "grep"],
  [new RegExp(String.raw`^find${args}$`, "i"), "find"],
  [new RegExp(String.raw`^git\s+(?:status|diff|log|show)${args}$`, "i"), "git"],
  // Branch, upstream and ahead/behind queries that git status already answers.
  [/^git\s+branch\s+--show-current$/i, "git"],
  [/^git\s+rev-parse\s+--abbrev-ref(?:\s+--symbolic-full-name)?\s+(['"]?)(?:HEAD|@\{u(?:pstream)?\})\1$/i, "git"],
  [/^git\s+rev-list\s+--left-right\s+--count\s+(['"]?)(?:HEAD\.\.\.@\{u(?:pstream)?\}|@\{u(?:pstream)?\}\.\.\.HEAD)\1$/i, "git"],
];
// Steps that add nothing on their own: moving to a folder or printing a label.
const filler = /^(?:cd(?:\s+\S+)?|pwd|echo(?:\s.*)?|printf(?:\s.*)?)$/i;
// Options that write files or run commands.
const acting = /\s(?:-delete|-execdir|-exec|-okdir|-ok|--pre|--output|-o)(?:[\s=]|$)/;

/** The tools that replace `command` when every step only looks something up, otherwise undefined. */
export function shellLookup(command) {
  if (typeof command !== "string" || unsafe.test(command) || acting.test(command)) return undefined;
  const tools = new Set();
  for (const step of command.split(/;|&&|\|\||\r?\n/).map((part) => part.trim()).filter(Boolean)) {
    if (filler.test(step)) continue;
    const tool = lookups.find(([pattern]) => pattern.test(step))?.[1];
    if (!tool) return undefined;
    tools.add(tool);
  }
  return tools.size ? [...tools] : undefined;
}

export function shellLookupReason(tools) {
  const names = tools.map((tool) => (tool === "git" ? "git (status shows branch, upstream and ahead/behind; tools.git in codemode if not loaded)" : tool)).join(", ");
  return `This command only looks things up. Use ${names} instead, batching independent lookups in one codemode call; keep bash for running programs.`;
}
