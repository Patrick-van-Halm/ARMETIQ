import { readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";

function stateFile() {
  const path = process.env.ARMETIQ_BENCH_DESKTOP;
  if (!path || !isAbsolute(path)) throw new Error("Missing isolated desktop state.");
  return path;
}

export function desktopDirectory() {
  return dirname(stateFile());
}

export async function closeDesktop() {
  // The evaluator owns and removes the temporary state directory.
  return undefined;
}

export async function runDesktop(args, signal, stdin) {
  signal?.throwIfAborted();
  const path = stateFile();
  const state = JSON.parse(await readFile(path, "utf8"));
  const [action, target, window] = args;
  const { windows, activeWindow, control, status } = state;
  const selected = windows.find(row => row.id === activeWindow);
  const ok = data => ({ ok: true, data });
  const denied = message => ({ ok: false, error: { code: "unsupported_action", message } });
  if (action === "list-windows") return ok(windows);
  if (action === "snapshot" && target === "--window-id" && window === selected.id) {
    return ok({
      window: selected,
      complete: true,
      tree: {
        role: "window",
        name: selected.title,
        children: [control, { role: "status", name: status }],
      },
    });
  }
  if (!["click", "set-value"].includes(action) || target !== control.ref_id) return denied("Unknown operation or control.");
  if (action === "set-value") {
    if (!control.available_actions.includes("SetValue") || typeof stdin !== "string") return denied("Control is not editable.");
    control.value = stdin;
  } else {
    if (!control.available_actions.includes("Click")) return denied("Control is not clickable.");
    state.status = state.clickedStatus;
    control.available_actions = [];
  }
  await writeFile(path, JSON.stringify(state));
  return ok(null);
}
