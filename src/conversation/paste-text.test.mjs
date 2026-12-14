import assert from "node:assert/strict";
import test from "node:test";
import { pastedText } from "./paste-text.ts";

test("trims blank lines and whitespace around plain text", () => {
  assert.equal(
    pastedText("\n\n  hello\n  world  \n\n", "", 0),
    "hello\n  world",
  );
});
test("keeps a fenced paste untouched", () => {
  const code = "\n```js\n  a();\n```\n";
  assert.equal(pastedText(code, "", 0), code);
});
test("keeps text pasted inside an open fence", () => {
  const draft = "```\nx\n";
  assert.equal(pastedText("\n  y\n", draft, draft.length), "\n  y\n");
});
test("trims after a closed fence", () => {
  const draft = "```\nx\n```\n";
  assert.equal(pastedText("\n y\n", draft, draft.length), "y");
});
test("normalizes CRLF", () => {
  assert.equal(pastedText("\r\n a\r\n  b\r\n", "", 0), "a\n  b");
});
test("whitespace-only paste becomes empty", () => {
  assert.equal(pastedText(" \n\t\n ", "", 0), "");
});
