---
name: update-docs
description: Keep ARMETIQ's README, visual guides and linked docs in sync with the app. Use for README refreshes, documentation baseline updates and the final documentation review of any repository change.
---

# Update ARMETIQ documentation

Start at the repository root. Read the [completion gates](../../../AGENTS.md#completion-gates) and [README](../../../README.md). Preserve unrelated edits.

1. **Choose the comparison.** For a routine change, check the final diff, including staged, unstaged and relevant new files. For a full refresh, also compare [the last sync](../../../.scaffold-docs.yml) with HEAD and audit the current app, not just recent commits. If the recorded revision is missing or invalid, start with the last README commit and flag the gap.
2. **Verify the reader's steps.** Trace affected labels, shortcuts, defaults, permissions and limitations to the UI and implementation. Check commands against package scripts, release instructions against the workflow and tool names against registrations. For shared behavior, check every affected entry point. Skip internal changes that leave the guidance accurate.
3. **Edit for the task.** Keep the Windows installer and first request ahead of source setup. Prefer short visual walkthroughs with searchable text and meaningful alt text. Keep detailed language recipes in the [language server guide](../../../docs/native-lsp-coverage.md). Update links and examples when moving material.
4. **Refresh only affected images.** Follow [native UI checks](../../../docs/native-ui-checks.md) using an isolated window and non-sensitive data. Inspect the final crop at README width. Exclude private paths, chats, credentials and account details. Identify illustrations as such; don't use them as evidence of a working flow.
5. **Verify and report.** Check local links, heading anchors, images and changed commands. Inspect scripts before running them; don't install, publish or spend money to verify instructions. Report untested steps. For a fully verified baseline refresh only, record the reviewed HEAD and date in the sync file and note any uncommitted changes separately. Never advance it for a partial pass.

Report the changed guidance or why no edit was needed. A documentation review does not replace the tool benchmark gate.
