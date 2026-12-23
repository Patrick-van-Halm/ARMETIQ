# Agent instructions

## Branding

ARMETIQ is its own product, built on Pi. Use **ARMETIQ** as the product name in user-facing copy. Refer to the **Pi engine** only when explaining engine-specific status or troubleshooting, such as “Starting Pi engine…”. Keep upstream names accurate in technical references.

## Shared paths

When workflows make the same decisions and have the same effects, route them through one implementation. Before adding a parallel path, trace the existing callers and check whether they can share the same validation, state transitions and error handling. Keep genuinely different behavior at the boundary and explain why it differs. Similar names or shapes alone are not a reason to couple unrelated workflows.

## Provider behavior

Use one execution, recovery, settings and reporting path for all providers and models. Express differences as capabilities or normalized events at the provider boundary. Keep authentication, protocol translation, billing and quota detection with the adapter that understands them.

Before adding a provider or model exception, identify the protocol requirement or reproducible failure that makes the shared behavior unsuitable. Keep the exception narrow and record the reason beside it. Require comparative benchmark evidence for model-specific prompt or routing optimizations.

## Validation

Verify assumptions about the project, environment, and behavior before relying on them. Reuse a routine check only if you verified the same thing in the current conversation no more than five messages back and nothing relevant has changed. Run the required completion checks on the final changes regardless.

When delegating work based on a past session, give the worker the full session UUID and the message IDs for both the claim and its evidence. Assign each shared benchmark to one worker. Have the parent run the required gates on the combined changes; a focused worker result does not replace a required full benchmark.

## Completion gates

For every change, follow [update-docs](.agents/skills/update-docs/SKILL.md) to review [README.md](README.md) against the final diff. Update affected guidance in the same change or report why it remains accurate.

Before declaring a code change complete:

1. **Type-check the final changes.** For TypeScript changes, a passing `npm run check:web` includes `tsc --noEmit`; do not run it twice. If Biome stops the script before TypeScript runs, the type-check is still outstanding. For Rust changes, run `cargo check` from `src-tauri`. Both gates apply when both languages change.
2. **Run the AI-slop gate.** Run `npm run check:slop`. It runs [`tools/max-file-lines.mjs`](tools/max-file-lines.mjs), then the latest aislop through `npx` with [`.aislop/config.yml`](.aislop/config.yml) and [`knip.json`](knip.json). It must exit 0. Fix new errors and warnings in affected code; file-size warnings are advisory. Suppress a false positive only with a scoped `aislop-ignore-next-line <rule> -- <reason>` comment or a config entry that explains why.
3. **Validate affected UI in the running app.** For any change that affects the UI, run the app, exercise the changed user flows, and inspect how they look and behave. Check the normal path and any affected loading, empty, or error states. Resize the window to check for clipping or overlap. Use the Tauri app for flows that depend on native features. A passing build or static code review does not count as UI validation.

4. **Maintain and benchmark tools.** For every tool addition, change or removal, including shared behavior, descriptions and usage guidance, follow [tools-changed](.agents/skills/tools-changed/SKILL.md) and the [tool change gate](tools/autoresearch/program.md#tool-change-gate). Benchmark each candidate until improvement stalls. Missing authorization, budget or evidence leaves the gate unverified.

Run independent gates such as `npm run check:web` and `npm run check:slop` in parallel on the same final revision. Collect both results even if one fails. Serialize checks that compete for a native window or Cargo build lock.

Report the checks run and the UI flows exercised. If a required check fails or cannot be run, report the blocker and leave the change unverified. Do not call it complete.

### Local UI tooling

An empty browser tool search means no matching callable tool was found in this session; it does not check local installs. Check existing local tooling once (for example, installed Playwright or an available CDP endpoint) and use a suitable option. For Windows native flows, start with `node tools/native-ui.mjs` ([readiness, timeout diagnosis, and cleanup](docs/native-ui-checks.md)). Other agents may be testing at the same time. Before launching, check whether another test is running: in PowerShell, `Get-NetTCPConnection -State Listen -LocalPort 1420,9222 -ErrorAction SilentlyContinue` lists a listener on the default dev or CDP port. If either is in use, launch on a free pair instead, such as `node tools/native-ui.mjs --port 9223 --dev-port 1421`. Never attach to, take over, or stop an instance you did not start. Pass the same pair to `--inspect` and `--attach-only`. Wait for the control the flow needs, not a fixed delay. Use the same window for inspection, interaction, and resize; inspect the resulting screenshots together. Exercise the running Tauri app through WebView2 or desktop controls; a standalone browser preview does not count. If no suitable route works, report the specific blocker and leave UI validation unverified.

If Playwright is missing and needed for native UI debugging, install only `playwright-core` with `npm install playwright-core` in a temporary check folder **outside the repo**. Run the check script from that folder and use `chromium.connectOverCDP(endpoint)` with the endpoint printed by `node tools/native-ui.mjs` (`--attach-only` to reuse an existing window without launching one). Do not add a repo dependency or download a browser. For simple CDP checks, Node 24’s built-in `WebSocket` can connect directly to the helper’s `targetWebSocket` without an install.

## Web linting

Run `npm run check:web` for Biome formatting, lint, and TypeScript checks. [`biome.json`](biome.json) defines the active rules. Fix lint errors in affected code and report unrelated baseline failures separately.

- Handle promises and avoid empty blocks. Prefer typed property access and direct calls over `Reflect.get` and `Reflect.apply`.
- Keep `unknown` explicit at input boundaries and narrow it before use. Avoid chained type assertions and aliases that hide `unknown`.
- Keep source files focused, including Rust. `npm run check:slop` warns at 400 lines (aislop) and fails above 1,000 (`tools/max-file-lines.mjs`), ignoring leading and trailing blank lines. Warnings are advisory; split files by responsibility rather than compressing code to fit.
- When splitting a file under `src/`, move the resulting files into the closest existing feature or responsibility directory. Create a focused subdirectory if none fits, and update affected imports and exports.

## UI quality

Design for developers and vibe coders. Make common workflows easy to discover without assuming deep technical knowledge. Use plain language for actions and errors, and keep advanced options and diagnostics easy to find without crowding the main workflow.

Before adding or changing UI, read [`docs/design-guidelines.md`](docs/design-guidelines.md): shared sizes, colors and states, fewest actions, shortcuts, and inline UI before modals.

Build modern, uncluttered screens that make the next action obvious. Reuse existing components and visual patterns. Use clear labels, a strong visual hierarchy, consistent spacing and typography, and readable contrast. Keep secondary controls from competing with the primary action. Check keyboard navigation and visible focus for changed controls.

### Cards

A card marks a self-contained unit: content and controls that belong together and read as one thing apart from the surrounding page. Before adding one, name that unit. If the only reason is emphasis or decoration, use spacing, type, and hierarchy instead.

Use a card for:

- A form or multi-part flow embedded in a page, such as provider sign-in.
- A repeated item with its own data and actions.
- A status or error that pairs a message with its recovery action.
- An input surface whose controls work together, such as the composer.

Place these directly in the layout:

- A page's primary action, including the action in an empty state.
- Headings, helper text, progress indicators, and loading messages.
- Navigation rows and simple lists, which use dividers or hover states.
- A single control or line of text.

Build cards with `rounded-lg border border-border bg-card p-4`; use destructive border and background tints only for errors. Keep one level: split nested content with spacing or a divider. Give each card at most one primary action.

For every new or changed workflow, count the clicks from the user's starting point to the action. Remove unnecessary steps and keep extra clicks only when they clarify a choice or prevent a meaningful mistake. Provide discoverable keyboard shortcuts (hotkeys) for frequent actions while keeping the visible controls easy to find and use.
