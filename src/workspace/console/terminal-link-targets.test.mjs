import assert from "node:assert/strict";
import { test } from "node:test";
import { devUrls, terminalFileLocations } from "./terminal-link-targets.ts";

test("terminal dev links resolve only to complete loopback URLs", () => {
  const output =
    "Listening at http://localhost:5173/health, 127.0.0.1:8080 and (https://[::1]:444/)";
  assert.deepEqual(
    devUrls(output).map(({ label, index, url }) => [
      output.slice(index, index + label.length),
      url,
    ]),
    [
      ["http://localhost:5173/health", "http://localhost:5173/health"],
      ["127.0.0.1:8080", "http://127.0.0.1:8080/"],
      ["https://[::1]:444/", "https://[::1]:444/"],
    ],
  );
  assert.deepEqual(
    devUrls(
      "https://localhost.example:5173 http://localhost:8080@example.com http://localhost:65536 https://user@localhost:5173",
    ),
    [],
  );
});

test("terminal file links preserve line and column in diagnostics", () => {
  const output =
    "error at src/main.ts:7:3; (C:\\My Project\\server.ts:12:2) file:///projects/server.mjs:5:8";
  assert.deepEqual(
    terminalFileLocations(output).map(({ label, index }) =>
      output.slice(index, index + label.length),
    ),
    [
      "src/main.ts:7:3",
      "C:\\My Project\\server.ts:12:2",
      "file:///projects/server.mjs:5:8",
    ],
  );
});
