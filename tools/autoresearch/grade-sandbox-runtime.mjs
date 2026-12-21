import { access, copyFile, cp, mkdir, readdir, readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";

const available = path => access(path).then(() => true, () => false);
const copyTree = (from, to, filter) => cp(from, to, { recursive: true, dereference: true, filter });

async function copyFiles(from, to, pattern) {
  const names = await readdir(from);
  await Promise.all(names.filter(name => pattern.test(name)).map(name => copyFile(join(from, name), join(to, name))));
}

async function stagePython(source, dir) {
  const lib = join(source, "Lib");
  if (!await available(join(lib, "unittest", "__init__.py"))) {
    throw new Error("Sandboxed Python grading needs an installed CPython with its standard library beside python.exe.");
  }
  await Promise.all([
    copyTree(lib, join(dir, "Lib"), path => !["site-packages", "__pycache__"].includes(basename(path))),
    copyFiles(source, dir, /^(python\d*|vcruntime\d+(?:_\d+)?)\.dll$/i),
    available(join(source, "DLLs")).then(found => found && copyTree(join(source, "DLLs"), join(dir, "DLLs"))),
  ]);
}

async function stageTcl(source, dir) {
  const lib = join(dirname(source), "lib");
  const libraries = (await readdir(lib)).filter(name => /^tcl\d+\.\d+$/i.test(name));
  if (!libraries.length) throw new Error("Sandboxed Tcl grading needs the Tcl script library in ../lib beside the Tcl bin directory.");
  await Promise.all([
    copyFiles(source, dir, /^(tcl|libgcc|libwinpthread|libz|zlib|vcruntime\d+).*\.dll$/i),
    ...libraries.map(name => copyTree(join(lib, name), join(dir, "lib", name))),
  ]);
  return { TCL_LIBRARY: join(dir, "lib", libraries.sort().at(-1)) };
}

async function latest(parent, filter = () => true) {
  const names = (await readdir(parent)).filter(name => /^\d+\.\d+\.\d+$/.test(name) && filter(name));
  return names.sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
}

async function stageFsharp(source, dir, args) {
  const sdk = await latest(join(source, "sdk"));
  if (!sdk) throw new Error("Sandboxed F# grading needs a stable .NET SDK.");
  const fsharp = join("sdk", sdk, "FSharp");
  const { runtimeOptions: { framework } } = JSON.parse(await readFile(join(source, fsharp, "fsi.runtimeconfig.json"), "utf8"));
  const shared = join("shared", framework.name);
  const version = await latest(join(source, shared), name => name.split(".").slice(0, 2).join(".") === framework.version.split(".").slice(0, 2).join("."));
  if (!version) throw new Error(`Missing ${framework.name} runtime for .NET SDK ${sdk}`);
  const fxr = join("host", "fxr");
  const host = await latest(join(source, fxr));
  await Promise.all([fsharp, join(shared, version), join(fxr, host)].map(path => copyTree(join(source, path), join(dir, path))));
  return ["exec", join(dir, fsharp, "fsi.dll"), ...args.slice(1)];
}

export async function stageInterpreter(kind, runtime, root) {
  const source = dirname(runtime.command);
  const dir = join(root, "runtime");
  await mkdir(dir);
  const command = join(dir, basename(runtime.command));
  await copyFile(runtime.command, command);
  let args = runtime.args;
  let paths;
  if (kind === "python") await stagePython(source, dir);
  if (kind === "awk") await copyFiles(source, dir, /^lib(gcc|gmp|iconv|intl|mpfr|ncurses|readline|winpthread).*\.dll$/i);
  if (kind === "tcl") paths = await stageTcl(source, dir);
  if (kind === "fsharp") args = await stageFsharp(source, dir, args);
  return { command, args, paths };
}

export function prototypeRuntime(runtime, cwd) {
  return {
    command: relative(cwd, runtime.command),
    args: runtime.args.map(arg => isAbsolute(arg) ? relative(cwd, arg) : arg),
    ...(runtime.paths && { paths: Object.fromEntries(Object.entries(runtime.paths).map(([key, path]) => [key, relative(cwd, path)])) }),
  };
}
