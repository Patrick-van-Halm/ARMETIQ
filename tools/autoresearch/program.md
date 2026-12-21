# ARMETIQ harness autoresearch

Use this as the experiment agent's instructions. Follow [Karpathy's loop](https://github.com/karpathy/autoresearch/blob/master/program.md): freeze the evaluator, establish a baseline, change one thing, measure it, keep or discard, repeat. The agent proposes edits; the CLI scores them and tracks the incumbent. It never resets Git or edits production files.

## Start offline

Use Node.js 24+, Git and `npm ci` in a public checkout. No private dataset is required. Run from the repository root. Example in PowerShell 7.4+:

```powershell
npm run test:bench
npm run --silent bench:tools -- --list
$dir = "tools/autoresearch/results/loop-01"
New-Item -ItemType Directory -Path $dir
node tools/autoresearch/run.mjs plan dev --pack core > "$dir/base.json"
```

`plan <dev|holdout> [extensions-directory] [provider/model]` is offline. The default uses the checkout's `src-tauri/src`. Preserve the exact baseline and each retained extension directory outside the experiment workspace. Use only a disposable working copy for edits. Never change the fixtures, benchmark, acceptance tests or thresholds during a series. Do not tailor behavior to case names or answers.

## Local Windows controls

Windows `plan` and `trial` default to `--execution sandboxed` for both layers. The separate `sandboxed` command exercises real Pi RPC with scripted responses and never writes a score. Use Windows x64, local NTFS storage, Rust, Git for Windows and Node 24 with npm in their standard Program Files locations. Install `rg` and `fd` on PATH. Use a new trusted npm prefix outside the checkout (PowerShell):

```powershell
$env:ARMETIQ_PI_NODE = Join-Path $env:TEMP (New-Guid).Guid
npm install --prefix $env:ARMETIQ_PI_NODE --ignore-scripts --no-audit --no-fund @earendil-works/pi-coding-agent@1.10.0
Copy-Item (Get-Command rg.exe).Source "$env:ARMETIQ_PI_NODE/rg.exe"
Copy-Item (Get-Command fd.exe).Source "$env:ARMETIQ_PI_NODE/fd.exe"
Invoke-WebRequest https://frippery.org/files/busybox/busybox-w64u-FRP-6354-g5f09fb446.exe -OutFile "$env:ARMETIQ_PI_NODE/sh.exe"
if ((Get-FileHash "$env:ARMETIQ_PI_NODE/sh.exe").Hash -ne '36b266923fc5765b42f5f981319f39568498fba60b53ccf26e8fc1e575e2a9a9') { throw 'Unexpected shell binary' }
cargo build --locked --manifest-path tools/sandboxed/Cargo.toml
node --test --test-concurrency=1 tools/sandboxed/*.test.mjs
npm run --silent bench:tools -- sandboxed
```

Regenerate the plan after setup. An offline plan with a null runtime cannot launch. Keep the same prefix and lockfile across comparisons. For stack and architecture tasks, point `ARMETIQ_VAULT_EXE` at the trusted ARMETIQ executable; only the binary is copied for its graph and checkout commands. No vault or login is staged. Set `ARMETIQ_TEST_SANDBOX_GRADING=1` to exercise the native grading controls in `npm run test:bench` once the interpreters below are available.

Every attempt uses a new private worktree and a unique [AppContainer and process job](../sandboxed/README.md). No network capabilities are requested. Windows system resources and files already shared with packaged apps can remain accessible: keep sensitive data out of those locations. The launcher rejects links, waits for descendants to exit and validates the tree again before grading. Executable graders run in a separate fresh AppContainer. There is no unrestricted retry. The host mediates only the approved provider, synthetic services and exact fixture readiness/ownership probes. Local children use private files for stdio; Node tests use `--test-isolation=none` because the default test runner creates unsupported Windows pipes. Pi's shell tool uses BusyBox `sh`, not MSYS Bash. Arbitrary IPC, shell-specific extensions and unlimited output are not supported.

Run `node tools/autoresearch/run.mjs sandboxed --prewarm` to compare serial and paired startup offline. Each worker has its own AppContainer and runtime. Both must finish Pi setup before either prompt starts. The second waits without an inference bridge until the first is graded and cleaned up. The comparison reports one warm-up pair separately from eight rounds, balancing mode and tool order. Compare `wallMs` and both `promptMs` values independently. Even idle workers can affect latency, so paired startup is unavailable in scored trials.

These controls are not evidence of model accuracy or speed. The sandboxed runtime and explicit external execution are distinct comparison conditions.

## Cases and packs

The default `all` has **68 distinct tasks**: 34 development and 34 holdout. Each split runs three serial rounds in fresh workspaces (102 attempts, not 102 unique tasks). Use `--pack` with `--list` or `plan` to narrow the cost. The plan carries the selection into `trial`; use the same pack for every plan in a ledger directory. Start a new ledger for dataset v6; workspace names and task wording changed.

| Pack | Dev | Holdout | Examples |
| --- | ---: | ---: | --- |
| `upstream` | 6 | 6 | [Commander, Day.js, ini, Marked](fixtures/projects/README.md) and [eight more GitHub bug fixes](fixtures/extra/README.md) |
| `stack` | 5 | 5 | [Multi-repo migrations, incident diagnosis](fixtures/stack/README.md), release evidence, rollout, rename, concurrent checks |
| `interfaces` | 4 | 4 | REST API, grep, reactive updates, metered I/O |
| `structures` | 4 | 4 | Tree construction, graph DSL, linked lists, SGF parsing |
| `algorithms` | 5 | 5 | Discount optimization, bowling, poker, variable-length encoding |
| `languages` | 4 | 4 | Forth interpreter, text transformations, natural-language arithmetic |
| `awk` | 2 | 2 | Rollout standings, alias registry, heartbeat compression, log search |
| `tcl` | 2 | 2 | Nested release plans, sensor buffer, quota transfers, template diagnostics |
| `fsharp` | 2 | 2 | Settlement ledger, warehouse robot, calibration lookup, dispatch clock |

`core` is a quick **subset** of the first two packs: two bugs and two stacks per split. It adds no unique cases. `research` combines `awk`, `tcl` and `fsharp` without duplicating tasks. Results include `bySuite` metrics for projects, stack, Polyglot and each research language, so compare like with like. Use a smaller pack if the full plan cannot fit the reservation cap. Keep the evaluator checkout fixed; pass a separate `src-tauri/src` directory for each candidate.

The `interfaces`, `structures`, `algorithms` and `languages` packs use all 34 Python tasks in [Aider Polyglot at 7e0611e](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice), authored by [Exercism contributors](https://github.com/exercism/python). Their [upstream licensing and credits](https://github.com/Aider-AI/polyglot-benchmark/blob/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/README.md) apply. No exercises are vendored. Install Python 3.11+ (`python` on Windows, `python3` elsewhere). A batch loads pinned starter files, instructions and tests once. Only the submitted module is graded with fresh copies of the original tests. Reference solutions are for controls only. This is a one-turn ARMETIQ evaluation, not an Aider leaderboard score.

To verify the Python cases without a model, set `ARMETIQ_TEST_UPSTREAM=1` and run `node --test tools/autoresearch/polyglot.test.mjs`, then unset the variable. The controls verify that the starter fails and the reference passes even if visible tests are deleted.

Project setup shallow-fetches pinned commits from GitHub. Graders run independent functional checks outside the checkout. The stack scenarios use original fictional repositories and an offline forge, not live PRs. These are not official leaderboard scores. To exercise upstream controls, [run the opt-in GitHub tests](fixtures/projects/README.md); the default test run skips downloads. An installed Pi engine enables an offline transport test with synthetic usage, never included in the score.

## Tool-specific cases

Alongside `all` (the unchanged end-to-end set), `tools` has **258 distinct cases for 42 tools**. That makes 326 tasks across the two layers. Use one ledger per pack. Inspect the catalog and plan without a provider:

```sh
npm run --silent bench:tools -- --coverage
npm run --silent bench:tools -- --list --pack tools
npm run --silent bench:tools -- plan dev --pack tool:read
npm run --silent bench:tools -- plan holdout --pack tool:read
```

Each `tool:<name>` runs discovery, execution, efficiency, recovery and discrimination (avoidance) on dev, plus an independent positive holdout. That's 15 dev attempts and 3 holdout attempts per mode, or 645 and 129 for `tools`. Coverage counts designed opportunities, **not observed usage**. Prefer individual packs; do not lower spend bounds to fit the full suite.

`tool:code_graph` includes two modes. Use `--pack tool:code_graph:architecture` for the native project overview, dependency direction and lockfile resolution across repositories. Use `--pack tool:code_graph:contracts` for the local scanner without the native helper. Compare each mode in its own ledger. Native plans fingerprint the executable at `ARMETIQ_VAULT_EXE`; set it before generating trial bounds. A correct answer obtained by reading files can pass the outcome check without demonstrating graph adoption. The project graph infers relationships from metadata; it is not a function call graph.

`correct` grades the requested result. A targeted `passed` also requires the target to be registered and used successfully, or not called at all for discrimination. Efficiency requires one error-free target call, allowing two for skill outline/section, desktop window lookup/read and checkout MCP discovery/call. A completed failing check, archived-session response or cancelled worker question is a valid result, not a transport failure. Other errors do not count as adoption; a successful retry can still pass recovery. The outcome grader must still accept the answer or side effect. A call alone does not establish that the agent used its result.

`byTarget` separates adoption and avoidance counts, availability, correctness and passes. Both layers report `toolUsage`: completed Pi RPC calls, errors, nested calls (included in calls), serialized content bytes and summed tool milliseconds. Parallel durations can overlap. Child-worker model usage counts toward tokens; tool calls private to a child process are not inferred from transcripts. The ledger stores counters, not prompts, tool arguments, answers or tool output.

Fixtures use disposable Git checkouts, local process and readiness probes, synthetic conversations and worker rosters, and offline desktop, web, settings and MCP hosts. They test tool behavior, not external service availability. Use an isolated machine for connected runs: temporary directories alone are not a security sandbox. `computer_use` requires an extension snapshot containing `computer-use.js` registered by `web-tools.js`; its transport is replaced, not the user's desktop. Production desktop controls skip when this extension is absent. Worker and stack packs require the Pi engine and stack checks need the native helper. Listener ownership checks require Windows PowerShell or Linux `ss` (iproute2). Test cases and controls live under [tools/](tools/).

## Research and prototyping

`npm run --silent bench:tools -- plan dev --pack research` schedules 18 attempts. Each workspace contains a local `REFERENCE.md` with domain rules and runtime notes, a sample, and a runnable probe. `node probe.mjs` compares sample output; `node probe.mjs custom.in` runs an experiment. The grader copies only the submitted program into a fresh directory per input and checks both the sample and unseen cases. Editing the probe cannot change the grade. Results measure behavior, not memorization or proof that a particular tool was used.

The tasks are original operational variants inspired by [Exercism AWK](https://github.com/exercism/awk/tree/main/exercises/practice), [Tcl](https://github.com/exercism/tcl/tree/main/exercises/practice) and [F#](https://github.com/exercism/fsharp/tree/main/exercises/practice). Each fixture's `source` is the exercise slug. The manual and executable examples draw on [the Gleam/MoonBit documentation study](https://github.com/Devy99/no-resource-pl-study) and [Terminal-Bench 2's Scheme-like evaluator](https://github.com/harbor-framework/terminal-bench-2/tree/main/schemelike-metacircular-eval). Neither external benchmark is bundled or scored.

For `all` or `research`, install GNU Awk 5 (`gawk`), Tcl 8.6+ (`tclsh`) and a .NET SDK with `dotnet fsi` (tested with .NET 10). Single-language packs need just their interpreter. Put executables on PATH; sandboxed Windows requires **native** GNU Awk 5 with its DLLs (see [GNU's Windows builds](https://www.gnu.org/software/gawk/manual/html_node/PC-Binary-Installation.html); tested with ezwinports 5.4.2). The MSYS build in Git for Windows cannot run in AppContainer. Use installed CPython with its adjacent standard library for Python packs. Interpreter availability is checked before provider calls, and version changes invalidate comparisons. To run all three language controls locally without a provider:

```powershell
$env:ARMETIQ_TEST_RESEARCH = "1"
node --test tools/autoresearch/research.test.mjs
Remove-Item Env:ARMETIQ_TEST_RESEARCH
```

## Connected prerequisites

**Sandboxed Windows:** The connected adapter is pinned to `openai-codex/gpt-6.1-terra` via Pi 1.10.0. Pipe a short-lived, benchmark-only Codex access token from an approved secret manager to the CLI's standard input. Never pass it in arguments, environment variables, files or the plan. The host alone sends the fixed HTTPS request. The text-only bridge does not replay provider reasoning signatures. It checks usage for parent, titles and nested workers against host receipts. No interactive sign-in, token refresh or arbitrary provider URL is accepted. A failed trial preserves aggregate interruption accounting, not prompts or answers.

**External execution only:** `--execution external` uses the original direct launcher and must be specified on both Windows plan and trial. It is the default outside Windows. Run in an isolated, disposable environment. **A temporary checkout is not a security sandbox.** Model-generated commands and edited code execute locally. Do not mount personal files or production credentials. Restrict network access to the required services. Use a configured ARMETIQ provider account with a budget. Set `ARMETIQ_PI_INSTALL` to the directory containing `pi` (`pi.exe` on Windows), `ARMETIQ_VAULT_EXE` to the built ARMETIQ executable providing the vault and stack helper, and use the matching `ARMETIQ_CREDENTIAL_DIR` if needed. Never put secrets in a plan or report.

The runner uses Pi RPC with ARMETIQ coding extensions for projects and the production stack coordinator or direct checkout tools for stacks. It excludes personal skills, external MCP configuration, interactive approvals and standalone project subagents. It selects low reasoning when available, otherwise off, disables auto-retry, and stops on incomplete telemetry or a 180-second worker timeout. This measures the selected harness path, not desktop startup or every tool.

## Run one iteration

1. Agree on a maximum number of trials, time and spend **including holdout**. Without authorization stop at planning. Add a justified numeric `upperBoundUsd` and string `justification` to **every job** in the generated plan. The runner's $10 maximum per batch relies on your bounds; it is not a provider charge limit. Never invent bounds to make a plan fit. Deterministic answer and file checks decide accuracy. The runner stops after an overrun or missing cost report. A bound cannot interrupt an in-flight call. For sandboxed runs also add a reviewed top-level `batchLimitUsd` (maximum $10, at least the sum of job bounds). Each concurrent request holds $2.63 until its receipt arrives, so allow headroom for simultaneous title and worker requests. A missing receipt retains the hold. New requests stop at the job's settled ceiling or if the batch cannot admit the next hold.
2. Run the baseline once. Inspect per-case results. Choose one general hypothesis, such as reducing repeated context in a tool result. Start from the retained snapshot. Name the experiment after the hypothesis. Regenerate and review bounds for every snapshot.

```powershell
# Windows sandboxed examples: replace Get-BenchmarkAccessToken with your approved token source.
Get-BenchmarkAccessToken | node tools/autoresearch/run.mjs trial dev $dir baseline "$dir/base.json"
# After one isolated edit:
node tools/autoresearch/run.mjs plan dev --pack core > "$dir/shorter-context.json"
# Add reviewed bounds before running:
Get-BenchmarkAccessToken | node tools/autoresearch/run.mjs trial dev $dir shorter-context "$dir/shorter-context.json"
```

3. Read `decision`, not just the exit code. On `keep`, preserve that snapshot as the next starting point. On `discard`, abandon only the isolated edit. Repeat within budget, serially, using the same model, host and cache conditions. `dev.jsonl` records decisions, metrics, extension hashes and comparisons. A stopped or incomplete batch is not evidence; keep its raw report and investigate before spending again. To score already collected runner stdout without provider calls, use `record dev $dir <name> <report.jsonl>` instead of `trial`. Supply one complete batch per file, in experiment order.
4. After freezing the winner, plan and run `holdout` twice in the same directory: original baseline first, then the retained winner, using their respective extension directories. The CLI checks snapshot hashes and allows only one comparison. Report both splits. Do not promote a holdout discard or tune against the held-out answers. A holdout here is a public validation split, not a secret test set.

## Decision rule

No case may lose correct answers or verified passes. More correct answers or passes wins first. For tied accuracy with verified successes, reject higher total or non-cache-read tokens or a mean latency increase over 5%. Otherwise keep a reduction in either token count or a latency reduction of at least 5%. Ties discard. The latency band is a noise heuristic, not a significance test.

`meanAnswerMs` spans prompt dispatch to final answer, not fixture setup or grading. Case counters and `answerMs` are sums over all rounds, including wrong answers. Tokens include parent, title, subagent and stack worker usage, including nested workers. `cacheReadShare` divides cached reads by **all** tokens. `nonReadTokens` includes uncached input, output and cache writes; it rewards reuse at fixed volume without claiming a universal dollar price. Watch for cache warming and rerun close results on dev before freezing.

## Tool change gate

For a model-facing tool change, identify a realistic task that exercises the changed behavior and a related task that should not regress. If coverage is missing, add a case and a separate holdout family before benchmarking. Grade end-to-end outcomes independently of tool choice. Also run the affected targeted pack to check adoption and avoidance. Include a negative control that fails for a plausible wrong result. Run `npm run test:bench`, compare the original and changed extensions on development, then validate the retained change on holdout. Report the model, revisions, cases, failed attempts, decisions and all four metrics. If connected evaluation is unavailable or not authorized, report that gap rather than claiming an improvement.

For larger independent evaluations, [SWE-bench Pro V2](https://github.com/scaleapi/SWE-bench_Pro-os/tree/main/v2) offers single-repository Harbor tasks. [CrossSWE](https://huggingface.co/datasets/CrossSWE/CrossSWE-Bench) covers coordinated multi-repository changes. Neither dataset is bundled. Review upstream rights and container access, pin revisions and validate empty and reference patches before introducing a new series.
