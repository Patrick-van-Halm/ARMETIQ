import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseRange } from "./read-views.js";

// Match the explorer's virtual roots (stack::file_repos), keeping numbered
// worker addresses valid even when two members have the same folder name.
export function stackRoots(repos) {
  const roots = new Map();
  for (const address of repos.keys()) {
    const label = address.replace(/^\d+:/, "").replace(/[\\/]/g, "-");
    let name = label;
    for (let n = 2; roots.has(name); n++) name = `${label} (${n})`;
    roots.set(name, address);
  }
  return roots;
}

// Mirror file_explorer/stack_files.rs. Require exact directory entries (not
// Windows short names), and never follow links into private or external data.
const privateRoot = /^(stack\.json|group\.json|groups|\.archived)$/i;
const secret = /^(?:\.(?:git|ssh|gnupg|aws|azure|kube|pi|armetiq|netrc|npmrc|pypirc)|credentials(?:\.json)?|id_(?:rsa|dsa|ecdsa|ed25519))$|^\.env\.|\.(?:env|pem|key|p12|pfx)$/i;

export async function sharedFileArgs(root, roots, input) {
  if (input.repo !== undefined || !input.path) return;
  const clean = path => path.replaceAll("\\", "/").replace(/^@/, "").replace(/^\.\//, "");
  const path = clean(input.path);
  const first = path.split("/", 1)[0];
  const member = name => roots.has(name) || [...roots.values()].includes(name);
  if (member(first)) return;
  if (!(await lstat(root)).isDirectory()) throw new Error("Invalid stack directory.");
  const entries = await readdir(root);
  if (!entries.includes(first)) return;
  const unavailable = new Error("Use existing shared stack files only. Address repository files separately.");
  async function validate(file) {
    const parts = file.split("/");
    if (member(parts[0]) || privateRoot.test(parts[0])) throw unavailable;
    let target = root;
    for (const [i, part] of parts.entries()) {
      if (!part || /[:\p{Cc}]|[. ]$/u.test(part) || secret.test(part)) throw unavailable;
      if (!(i ? await readdir(target) : entries).includes(part)) throw unavailable;
      target = join(target, part);
      const info = await lstat(target);
      if (i < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) throw unavailable;
    }
    return `./${file}`;
  }
  const args = { ...input, path: await validate(path) };
  if (input.more) args.more = await Promise.all(input.more.map(async spec => {
    const item = parseRange(spec);
    return { ...item, path: await validate(clean(item.path)) };
  }));
  if (input.edits) args.edits = await Promise.all(input.edits.map(async edit =>
    edit.path === undefined ? edit : { ...edit, path: await validate(clean(edit.path)) }));
  return args;
}

const searchable = new Set(["grep", "find", "ls"]);

export function routeCheckout(roots, name, input) {
  const { repo, ...args } = input;
  const addresses = new Set(roots.values());
  const resolve = (key) => addresses.has(key) ? key : roots.get(key);
  const choose = () => new Error(`Specify repo or prefix path with a repository: ${[...addresses].join(", ")}.`);
  let address = resolve(repo);
  if (repo !== undefined && !address) throw choose();
  function relative(path) {
    if (path === undefined) return path;
    const clean = path.replaceAll("\\", "/").replace(/^@/, "");
    if (/^(?:[/~]|[a-z]:)/i.test(clean) || clean.split("/").includes("..")) throw new Error("Use checkout-relative paths without '..'.");
    if (address && clean.startsWith("./")) return clean;
    const scoped = clean.replace(/^\.\//, "");
    const first = scoped.split("/", 1)[0];
    const prefix = resolve(first);
    if (!prefix) return clean;
    if (address && prefix !== address) throw new Error("Conflicting repository paths. Use a separate call for each checkout.");
    address = prefix;
    return scoped.slice(first.length + 1) || ".";
  }
  if (args.path !== undefined) args.path = relative(args.path);
  if (!address && roots.size === 1) address = roots.values().next().value;
  if (args.more) args.more = args.more.map(relative);
  if (args.edits) args.edits = args.edits.map((edit) => edit.path === undefined ? edit : { ...edit, path: relative(edit.path) });
  if (!address && !searchable.has(name)) throw choose();
  return { address, args };
}
