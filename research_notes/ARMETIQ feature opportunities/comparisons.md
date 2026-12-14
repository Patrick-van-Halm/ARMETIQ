# Comparable coding-agent desktop workflows

## 1. How do developers manage parallel work?

### Takeaway
Separate conversations, filesystem isolation, and attention triage solve different problems. A useful desktop app shows which tasks need the developer now, not merely which are running.

### Cited Findings
- **Codex:** The desktop app launched February 2, 2026, with a March 4 Windows update. It groups task threads by project. The current worktree guide documents Git-backed isolated runs, detached HEAD by default for a new worktree chat, and storage costs from duplicated checkouts, dependencies, and caches. — [Launch announcement](https://openai.com/index/introducing-the-codex-app/), [Worktrees](https://learn.chatgpt.com/docs/environments/git-worktrees)
- **Claude Code in Desktop:** Sessions are listed together in the Code tab and can run in parallel. Worktree is off by default, so sessions ordinarily work in the project folder; users can opt in before starting, or set a default for a saved local or SSH environment. The separate CLI Agent View is a research preview with working, needs-input, completed, failed, and stopped states; it is not evidence that the Desktop sidebar has those same states. — [Desktop guide](https://code.claude.com/docs/en/desktop), [Agent View](https://code.claude.com/docs/en/agent-view)
- **Cursor:** The April 2, 2026 Cursor 3 release puts agents from multiple repositories and surfaces in one sidebar, with local, worktree, cloud, and remote SSH execution. `/best-of-n` runs alternative implementations in separate worktrees. On April 24, `/multitask` added asynchronous subagents as an alternative to queuing, and multi-root workspaces allowed a session to target multiple folders. The June 17 update added cloud subagents in their own VM and branch and reusable cloud environment snapshots. — [Cursor 3 announcement](https://cursor.com/blog/cursor-3), [3.0 changelog](https://cursor.com/changelog/3-0), [April 24 changelog](https://cursor.com/changelog/04-24-26), [June 17 changelog](https://cursor.com/changelog/cloud-in-agents-window)
- **VS Code:** The Agents window supports side-by-side sessions and scopes the files, changes, and other inspection tools to the active session. Experimental Inbox mode distinguishes questions, approvals, failures, completed responses, and PRs ready to merge; users can acknowledge, hold, or snooze without archiving. VS Code 1.150 (December 9, 2026) documents experimental local multi-root sessions, per-repo changes/worktrees, and editor handoff. Its worktree guide warns that parallel chats can share files and separate worktrees can still share ports and databases. — [Agents window](https://code.visualstudio.com/docs/agents/run/agents-window), [Inbox](https://code.visualstudio.com/docs/agents/run/sessions/organize-sessions#_triage-sessions-with-inbox-mode), [1.150 release notes](https://code.visualstudio.com/updates/v1_150), [Worktrees](https://code.visualstudio.com/docs/agents/run/worktrees)

### Inferences
- For ARMETIQ, show reasoned states such as **Needs input**, **Ready to review**, **Check failed**, and **Running**, with a direct next action. Keep acknowledgement separate from archive.
- Show the repo, branch, checkout, and environment before launch. Make shared vs. isolated files explicit; don't imply that a worktree also isolates processes or services.
- Defer bulk fan-out, hosted VMs, and speculative alternate implementations unless users can point to workflows that need them.

### Gaps
- Vendor documentation and release notes establish advertised or documented behavior, not adoption, latency, or performance under load. No live product tests or ARMETIQ code inspection. Preview and experimental features aren't assumed stable or widely enabled.

## 2. How do developers review and finish agent work?

### Takeaway
Put the diff, evidence, and next action together. A completed response is not a reviewed diff, and a reviewed diff is not proof that checks passed.

### Cited Findings
- **Codex:** The launch docs describe reviewing changes in the thread, commenting on the diff, and opening it in an editor. The current Code Review plugin shows PR files, comments, and checks; file-viewed state is specific to the displayed revision. GitHub code review is generally available; GitLab merge request support in the plugin is preview. — [Launch announcement](https://openai.com/index/introducing-the-codex-app/), [Code Review](https://learn.chatgpt.com/docs/code-review?surface=app)
- **Claude Code in Desktop:** Review files one by one and submit multiple line comments together. `/code-review` findings appear in chat; local, SSH, and WSL sessions additionally get a file-grouped review card with line-linked fix/dismiss controls. GitHub CI status stays with the session, with optional Auto-fix and Merge when ready; PR monitoring requires authenticated `gh`, Desktop merge-when-ready is disabled in SSH/WSL, and cloud diff against the base can omit changes that have not been pushed. — [Diff review](https://code.claude.com/docs/en/desktop#review-changes-with-diff-view), [PR status](https://code.claude.com/docs/en/desktop#monitor-pull-request-status)
- **Cursor:** The Cursor 3 diff view supports editing and reviewing changes, then staging, committing, and managing PRs. Cloud agents can attach demos and screenshots for reviewer verification. — [Cursor 3 announcement, April 2, 2026](https://cursor.com/blog/cursor-3)
- **VS Code:** The Agents window keeps files, changes, browser, and other inspection tools tied to the active session. Experimental Inbox mode can surface failed PR checks and review-ready results without archiving the session. — [Agents window](https://code.visualstudio.com/docs/agents/run/agents-window), [Inbox](https://code.visualstudio.com/docs/agents/run/sessions/organize-sessions#_triage-sessions-with-inbox-mode)

### Inferences
- Make review a checkpoint: show the exact revision, changed files, checks run, required checks not run, and supporting artifacts. Clear review marks when the revision changes and let selected findings return to the originating session.
- Treat a screenshot or demo as supporting evidence, not proof that a check passed. Prefer explicit actions and approvals before automated CI fixes or merges.

### Gaps
- No independent assessment of review quality, platform parity, or whether vendors catch particular failures. Environment-specific limits are vendor-documented, not independently reproduced.

## 3. What makes handoff safe and useful?

### Takeaway
Opening an editor, moving a conversation, and moving files are distinct operations. Say what moves, what stays, and what can be recovered before asking the developer to confirm.

### Cited Findings
- **Codex:** Handoff moves the same chat between foreground local checkout and background worktree, managing Git operations. Git allows a branch to be checked out at only one location. The docs call out foreground takeover for the usual IDE or when an app supports only one running instance. Codex-managed worktrees may be cleaned up on archive or under the configured limit; pinned or in-progress chats are protected, and Codex snapshots the worktree before automatic deletion to allow restoration. — [Worktrees](https://learn.chatgpt.com/docs/environments/git-worktrees)
- **Claude Code in Desktop:** Continue in cloud starts a new cloud session with the conversation carried as a summary. The dialog states whether files move and whether the source is archived; Desktop does not offer that move for SSH or WSL sessions. The CLI's cloud-to-local `--teleport` creates a local copy whose subsequent work does not sync to the cloud session. Desktop Open in opens the session's folder in an editor or file manager. — [Continue in another surface](https://code.claude.com/docs/en/desktop#continue-in-another-surface), [Claude Code in the cloud](https://code.claude.com/docs/en/claude-code-on-the-web)
- **Cursor:** Cursor 3 supports moving a cloud agent local for direct editing/testing or moving a local run to the cloud to continue away from the laptop. The April 24 release also documents moving an isolated branch to the local foreground in one click. — [Cursor 3 announcement, April 2, 2026](https://cursor.com/blog/cursor-3), [April 24 changelog](https://cursor.com/changelog/04-24-26), [June 17 changelog](https://cursor.com/changelog/cloud-in-agents-window)
- **VS Code:** Supported sessions can continue between the Agents window and editor without changing their harness, workspace, or worktree. Some remote editor handoffs only open the folder rather than continuing the session. Experimental reparenting of conversations also preserves history and working folders rather than relocating files. — [Continue between Chat view and Agents window](https://code.visualstudio.com/docs/agents/run/sessions/manage-sessions#_continue-between-the-chat-view-and-agents-window), [Organize sessions](https://code.visualstudio.com/docs/agents/run/sessions/organize-sessions)

### Inferences
- Separate **Open in editor** from **Bring changes here**. The first shouldn't change Git state. For the second, preview source and target branch/worktree, staged and untracked changes, conflicts, and what happens to the source session. Preserve a recoverable snapshot before cleanup and never silently copy ignored files across environments.
- Prioritize local takeover and resumable reviews over cloud migration. A handoff summary can carry task intent, revision, checks and artifacts, and outstanding decisions even if the destination cannot load the full conversation.

### Gaps
- No live testing of conflicts, dirty checkouts, simultaneous ownership, or recovery. The cited material doesn't establish comparable guarantees for transferring secrets or untracked files across all tools. Sources within each product are from the same vendor; they are not independent corroboration.
