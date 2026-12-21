import assert from "node:assert/strict";
import { test } from "node:test";
import {
  currentSuggestions,
  splitSuggestions,
  visibleProgress,
} from "./follow-up-suggestions.ts";

test("only complete trailing choices become actions, never streamed fragments or examples", () => {
  const example = "Example:\n```\n<!-- follow-up: Ignore me -->\n```";
  const footer =
    "<!-- follow-up: Run tests -->\n<!-- follow-up: Review changes -->";
  for (let i = 1; i <= footer.length; i++) {
    assert.equal(
      visibleProgress(`${example}\n${footer.slice(0, i)}`).trimEnd(),
      example,
    );
  }
  assert.deepEqual(splitSuggestions(`${example}\n${footer}`), {
    text: example,
    suggestions: ["Run tests", "Review changes"],
  });
  assert.deepEqual(splitSuggestions("Done.").suggestions, []);
});

test("progress choices last through tools, not into a new request or a finished answer", () => {
  const progress = {
    kind: "message",
    role: "assistant",
    progress: true,
    suggestions: ["Run tests"],
  };
  const final = {
    kind: "message",
    role: "assistant",
    suggestions: ["Review changes"],
  };
  const items = [progress, { kind: "tool" }];
  assert.deepEqual(currentSuggestions(items, 0), progress.suggestions);
  assert.equal(currentSuggestions(items), undefined);
  assert.equal(
    currentSuggestions([...items, { kind: "message", role: "user" }], 0),
    undefined,
  );
  items.push(final);
  assert.deepEqual(currentSuggestions(items), final.suggestions);
  assert.equal(currentSuggestions(items, items.length), undefined);
});

test("worker discoveries merge with the parent's choices only for the current request", () => {
  const worker = {
    status: "Running",
    suggestions: ["Check docs", "Run tests"],
  };
  const report = { kind: "subagent-report", status: "Finished", run: worker };
  const final = {
    kind: "message",
    role: "assistant",
    suggestions: ["Run tests"],
  };
  assert.deepEqual(currentSuggestions([], 0, [worker]), worker.suggestions);
  assert.deepEqual(currentSuggestions([report, final]), [
    "Run tests",
    "Check docs",
  ]);
  assert.equal(
    currentSuggestions([{ ...report, status: "Failed" }]),
    undefined,
  );
  assert.equal(
    currentSuggestions([report, { kind: "message", role: "user" }]),
    undefined,
  );
});
