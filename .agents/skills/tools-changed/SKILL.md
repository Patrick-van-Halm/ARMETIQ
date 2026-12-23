---
name: tools-changed
description: Maintain ARMETIQ model-facing tools whenever one is added, renamed, changed or removed, including shared behavior, prompts, exposure, schemas and output. Use to synchronize usage, tests and benchmarks and iterate on measured improvements.
---

# Maintain changed tools

Run from the repository root. Read the [tool change gate](../../../tools/autoresearch/program.md#tool-change-gate) and [completion gates](../../../AGENTS.md#completion-gates). The public harness protocol governs scoring, limits and holdouts.

1. **Identify affected tools.** Inspect the requested revision or working diff, including staged and new files. Trace registrations, shared helpers and callers across standalone and stack sessions. Record the original revision and preserve unrelated edits. If the original is unavailable, report the comparison gap rather than inventing a baseline.
2. **Align the contract.** Compare actual calls, outputs and failures with the schema, description, deferred summary, prompt rules, examples and usage guidance. Check both when to call the tool and when not to. Remove stale references after renames or removals. Run the [documentation review](../update-docs/SKILL.md) on the final candidate.
3. **Prepare offline.** Check existing tests first. Cover missing behavior at the smallest useful level and run affected tests. Run `npm run test:bench` and `npm run --silent bench:tools -- --coverage`. Verify adoption, avoidance, realistic outcomes, regression cases, a negative control and independent holdouts. Fill gaps before freezing the evaluator.
4. **Plan before spending.** Use `npm run --silent bench:tools -- plan dev --pack tool:read` as an example; substitute the actual target and plan related end-to-end cases separately. For removals, exercise the replacement and verify the retired tool is absent. Without explicit trial, time and spend limits including holdout, stop at offline evidence and report the gate as unverified.
5. **Measure and iterate.** Follow [Run one iteration](../../../tools/autoresearch/program.md#run-one-iteration) for each pack in its own ledger. Compare every distinct hypothesis with the retained version under the same conditions. Read the runner's decision, not just its exit status. Stop at `plateau: true` or the approved limits, whichever comes first. Never count interrupted runs as losses. Freeze any winner and compare it with the original on fresh holdout. Do not tune against holdout or promote a rejected result.

Report affected tools, test outcomes, model, revisions, cases, ledger locations, decisions, failures, metrics and stopping reason. Distinguish offline coverage from measured gains. Missing evidence or exhausted limits before validation leave the gate unverified.
