# Native UI checks on Windows

From this checkout, with Node.js 24, WebView2, and the normal Tauri dev prerequisites:

```powershell
node tools/native-ui.mjs
```

The helper looks for an ARMETIQ native window at `http://127.0.0.1:9222`. If no one is listening, it starts the local Tauri dev CLI once (without the file watcher) with a temporary WebView2 profile. A launched app runs in the background: npm, Vite and cargo share one headless console (output goes to the printed dev log), and the debug window opens off-screen, unfocused and without a taskbar button. CDP input, screenshots and `Browser.setWindowBounds` resizes still work. It prints a JSON connection record once the window is available:

- `endpoint`: the HTTP discovery URL, also accepted by Playwright's `chromium.connectOverCDP()`.
- `targetWebSocket`: the socket for the verified ARMETIQ window, for raw CDP clients.
- `source`: `existing` or `launched`.

Connect to the printed endpoint and select the existing ARMETIQ page. Exercise the flow, then resize the **native window** and check the same page again for clipping or overlap. Do not start a browser preview or open a second page for the resize check. When the helper launched the app, keep its terminal open until both checks are finished, then press Ctrl+C to stop the dev process tree. An attached app is not stopped or reconfigured.

A scripted check can import `withNativeUi` from `tools/native-ui.mjs` instead. It calls your async function with the same connection record and an abort signal. Ctrl+C cancels the check and rejects with `AbortError` if the callback has not already failed. A CDP connection means the window exists, not that the app is ready. In that callback, wait for the first control your flow uses to become actionable (for example, the enabled prompt for a composer check). Exercise the flow and resize in the same callback, close your own CDP connection, and return; the helper cleans up only a dev launch it owns.

## On the first UI timeout

Before retrying a locator or assertion, inspect the **same running window** from another terminal:

```powershell
node tools/native-ui.mjs --inspect
```

Pass the original `--port` if it differs from 9222. This only attaches; it never starts a fresh window. It reports the current page title and path, up to 8 headings and 24 controls from the accessibility tree (roles and names, not input values). A temporary WebView2 profile can open onboarding instead of Settings. If the heading or controls identify onboarding, handle it explicitly before checking Settings; a longer wait won't change the screen. If the snapshot is empty, check the page for a loading or error state rather than treating it as proof of the expected screen.

Checks using `withNativeUi` get the same snapshot on stderr when a `TimeoutError` escapes the check callback. The helper rethrows the original timeout without retrying. If your check catches the first timeout itself or your assertion throws a different error type, call `inspectNativeUi(connection, signal)` in that failure path before any retry.

## When attachment fails

- Use `--port 9223` (or another known port) to attach to a trusted local ARMETIQ instance or to avoid a CDP port conflict. Use `--attach-only` if you do not want to launch anything.
- Only loopback CDP is supported. Use known development endpoints, not port forwards, everyday browser profiles, or apps that were not launched with debugging enabled. The native-window check is not authentication.
- A port that answers but does not expose exactly one matching native window is not replaced. Unrelated browsers, a standalone Vite preview, and ambiguous targets do not qualify.
- Attachment allows up to four seconds. A new launch allows two minutes; for a cold build, inspect the printed temporary log and retry with e.g. `--startup-ms 240000`. If Vite's port 1420 is occupied, stop the dev process you own, attach to its already-enabled CDP port, or launch on free ports with e.g. `--port 9223 --dev-port 1421`.

## Parallel testers

Each launched instance needs its own CDP port and dev frontend port. Pass both, for example `node tools/native-ui.mjs --port 9223 --dev-port 1421`, and reuse the same pair for `--inspect` and `--attach-only`. The helper sets `ARMETIQ_DEV_PORT` for Vite and overrides Tauri's `devUrl` to match. Without the helper, run `npm run dev:web` with `ARMETIQ_DEV_PORT` set and pass the same port to `tauri dev --config` as `build.devUrl`.
