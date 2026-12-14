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
