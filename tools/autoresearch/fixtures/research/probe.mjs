import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const maxBuffer = 256 * 1024;

// Run the local sample with the interpreter selected in runtime.json.
export function execute(runtime, cwd, input, stdio) {
  const env = runtime.env ?? Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|systemroot|windir|comspec|pathext|temp|tmp|tmpdir|dotnet_root)$/i.test(key)));
  Object.assign(env, {
    LC_ALL: "C", HOME: env.HOME ?? cwd, USERPROFILE: env.USERPROFILE ?? cwd, DOTNET_CLI_HOME: env.HOME ?? cwd,
    DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: "1",
  });
  for (const [name, path] of Object.entries(runtime.paths ?? {})) env[name] = resolve(cwd, path);
  const result = spawnSync(resolve(cwd, runtime.command), runtime.args, {
    input, stdio, cwd, env, encoding: "utf8", timeout: 15000, windowsHide: true, maxBuffer,
  });
  if (result.error && !["ETIMEDOUT", "ENOBUFS"].includes(result.error.code)) throw result.error;
  return result;
}

export const normalize = text => text.replaceAll("\r\n", "\n").replace(/\n$/, "");

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const cwd = process.cwd();
  const read = name => readFileSync(join(cwd, name), "utf8");
  const result = execute(JSON.parse(read("runtime.json")), cwd, read(process.argv[2] ?? "sample.in"));
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.status !== 0) process.exitCode = 1;
  else if (!process.argv[2] && normalize(result.stdout) !== normalize(read("sample.out"))) {
    process.stderr.write(`Expected:\n${read("sample.out")}\n`);
    process.exitCode = 1;
  }
}
