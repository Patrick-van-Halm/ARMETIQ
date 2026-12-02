import { existsSync, readFileSync } from "node:fs";

// ARMETIQ installs an ACP agent only when its provider is used, and records it in this file.
// It is read on every lookup, so a waiting request can continue as soon as the install ends.
function manifest() {
  try {
    return JSON.parse(readFileSync(process.env.ARMETIQ_AGENTS_FILE ?? "", "utf8"));
  } catch {
    return {};
  }
}

export function installedAgent(id) {
  const agent = manifest().agents?.[id];
  return typeof agent?.node === "string" && typeof agent?.entry === "string" &&
    existsSync(agent.node) && existsSync(agent.entry) ? agent : null;
}

let ui = null;

// Extensions call this from `session_start` so a lookup can ask ARMETIQ for an install.
export function rememberUi(ctx) {
  ui = ctx?.ui ?? ui;
}

const WAIT_LIMIT = 15 * 60_000;

// Returns the installed agent, asking ARMETIQ to install it first when needed. ARMETIQ shows
// its progress; this waits until the agent is ready, the install fails, or `signal` aborts.
export async function requireAgent(id, product, signal) {
  const ready = installedAgent(id);
  if (ready) return ready;
  if (!ui) throw new Error(`${product} isn't installed yet. Restart ARMETIQ and try again.`);
  ui.notify(`armetiq-agent:${id}`);
  // ARMETIQ clears an earlier failure when it starts the new attempt, so a failure only
  // counts once it has been cleared.
  let attempting = !manifest().failures?.[id];
  const deadline = Date.now() + WAIT_LIMIT;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const agent = installedAgent(id);
    if (agent) return agent;
    const failure = manifest().failures?.[id];
    if (!failure) attempting = true;
    else if (attempting) throw new Error(`Couldn't install ${product}: ${failure}`);
  }
  throw new Error(`Installing ${product} is taking too long. Check Settings → About and try again.`);
}
