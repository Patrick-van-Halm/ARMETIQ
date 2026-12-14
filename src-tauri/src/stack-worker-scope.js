import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const scopedFileTools = new Set(["read", "ls", "grep", "find", "edit", "write"]);

function canonicalPath(path) {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(canonicalPath(parent), basename(path));
  }
}

function inside(path, root) {
  const part = relative(root, path);
  return part === "" || (part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part));
}

function gitPointerCommand(command, args, owners, cwd) {
  // Permit standalone pointer inspection, not commands run inside the nested checkout.
  if (/[\r\n;&|<>\x60$()]/.test(command) || args[0] !== "git" || owners.some(({ gitlink }) => !gitlink)) return false;
  const exactPointer = (arg) => owners.some(({ path }) => relative(resolve(cwd, path), resolve(cwd, arg)) === "");
  if (args[1] === "submodule" && args[2] === "status") {
    return args.slice(3).every((arg) => ["--", "--cached", "--recursive"].includes(arg) || exactPointer(arg));
  }
  if (args[1] === "ls-tree") return !args.includes("-r") && !args.includes("--full-tree") && exactPointer(args.at(-1));
  if (args[1] !== "diff") return false;
  const separator = args.indexOf("--");
  const pathStart = separator === -1 ? args.findIndex((arg, index) => index >= 2 && exactPointer(arg)) : separator + 1;
  const options = args.slice(2, separator === -1 ? pathStart : separator);
  return pathStart >= 2 && args.length > pathStart &&
    options.every((arg) => ["HEAD", "--cached", "--staged", "--stat", "--name-only", "--submodule=short"].includes(arg)) &&
    args.slice(pathStart).every(exactPointer);
}

export function nestedMemberBlock({ toolName, input }, cwd, nestedMembers) {
  const ownerOf = (value) => {
    if (typeof value !== "string") return undefined;
    const path = resolve(cwd, value.replace(/^@/, "").replace(/^~(?=[\\/])/, homedir()));
    const absolute = canonicalPath(path);
    return nestedMembers.find(({ path: dir }) => {
      const root = resolve(cwd, dir);
      return inside(path, root) || inside(absolute, canonicalPath(root));
    });
  };
  let owner;
  if (scopedFileTools.has(toolName)) {
    const more = Array.isArray(input?.more) ? input.more : [input?.more];
    const edits = Array.isArray(input?.edits) ? input.edits : [];
    owner = [input?.path, ...more.map((path) => typeof path === "string" ? path.replace(/:\d+(-\d+)?$/, "") : path),
      ...edits.map((edit) => edit?.path)].map(ownerOf).find(Boolean);
  } else if (["bash", "powershell", "check"].includes(toolName)) {
    const literal = toolName === "check" && input?.command === undefined;
    const command = literal ? "" : input?.command;
    if (typeof command !== "string") return undefined;
    const args = literal ? [input?.program, ...(input?.args ?? [])] : (command.match(/(?:"[^"]*"|'[^']*'|\\[ \t]|[^\s"'])+/g) ?? [])
      .map((arg) => arg.replace(/(['"])(.*?)\1/g, "$2").replace(/\\([ \t])/g, "$1"));
    const normalize = (value) => process.platform === "win32" ? value.replaceAll("\\", "/").toLowerCase() : value;
    const normalized = normalize(command);
    const named = new Set(args.filter((arg) => typeof arg === "string").flatMap((arg) =>
      literal ? [arg, arg.slice(arg.indexOf("=") + 1)] : arg.split(/[=;|&<>]/)).map(ownerOf).filter(Boolean));
    for (const member of nestedMembers) {
      const path = normalize(member.path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp("(^|[^\\w.-])" + path + "(?=$|[^\\w.-])").test(normalized)) named.add(member);
    }
    const owners = [...named];
    if (owners.length && !gitPointerCommand(command, args, owners, cwd)) owner = owners[0];
  }
  if (owner) return { block: true, reason: owner.path + " belongs to " + owner.address + ". Use HANDOFF TO " + owner.address + " instead." };
}
