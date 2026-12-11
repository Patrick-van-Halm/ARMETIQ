// Fails when a source file has more than 1,000 lines. aislop warns from 400 (see .aislop/config.yml).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const limit = 1000;
const source = /\.(?:[cm]?[jt]sx?|rs)$/;
const excluded =
  /^(?:src-tauri\/gen|src-tauri\/target|specs|\.serena|\.playwright-mcp|tools\/benchmarks\/projects\/(?:fixtures|solutions|acceptance))\//;

const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter(
    (file) => source.test(file) && !excluded.test(file) && existsSync(file),
  );

const oversized = files.flatMap((file) => {
  // Leading and trailing blank lines do not count.
  const lines = readFileSync(file, "utf8").trim().split(/\r?\n/).length;
  return lines > limit ? [`  ${file}: ${lines} lines`] : [];
});

if (oversized.length) {
  console.error(
    `Files over ${limit} lines. Split them by responsibility:\n${oversized.join("\n")}`,
  );
  process.exit(1);
}
