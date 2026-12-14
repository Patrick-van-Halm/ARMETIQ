import { execFile, spawn } from "node:child_process";
import { installedAgent, isRemote, rememberUi, requireAgent } from "./acp-agents.js";
import { createAcpProvider } from "./acp-provider.js";
import { callVault } from "./provider-auth.js";

// Claude runs through claude-agent-acp. ARMETIQ installs it, with its own Node.js, the first
// time Claude is used, and keeps it up to date from then on. In WSL and SSH workspaces the agent
// runs on that machine and uses the Windows Claude sign-in, which ARMETIQ passes through its server.
const AGENT = "claude-agent-acp";

const model = (id, name) => ({
  id,
  name,
  reasoning: true,
  // Claude Code has no way to turn thinking off on these models.
  thinkingLevelMap: { off: null, minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh" },
  input: ["text", "image"],
  // Usage is covered by the Claude subscription, so Pi must not report a dollar cost.
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_000_000,
  maxTokens: 128_000,
});

const models = [
  model("claude-opus-5-5", "Claude Opus 5.5"),
  model("claude-fable-5-2", "Claude Fable 5.2"),
  model("claude-sonnet-5-5", "Claude Sonnet 5.5"),
  model("claude-haiku-5-5", "Claude Haiku 5.5"),
];

// Claude Code must use its own sign-in, and Pi owns compaction and tool output limits.
function agentEnv() {
  const env = { ...process.env };
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "ARMETIQ_AGENTS_FILE", "ARMETIQ_REMOTE_AGENTS"]) {
    delete env[key];
  }
  return {
    ...env,
    DISABLE_AUTO_COMPACT: "1",
    MCP_TOOL_TIMEOUT: "86400000",
    MAX_MCP_OUTPUT_TOKENS: "200000",
    CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
  };
}

const cli = (agent, args) => [agent.entry, "--cli", ...args];
const launchEnv = (agent) => ({ ...agentEnv(), ...agent.env });

// The Windows Claude sign-in's current access token, read through the ARMETIQ vault. Only a remote
// engine asks: on Windows, Claude Code reads its own sign-in.
async function windowsAccess() {
  const exe = process.env.ARMETIQ_VAULT_EXE;
  if (!isRemote() || !exe) return null;
  try {
    const access = await callVault(exe, { op: "claude_access" });
    return typeof access?.token === "string" && Number.isFinite(access.expiresAt) ? access : null;
  } catch {
    return null;
  }
}

function isSignedIn(agent) {
  return new Promise((resolve) => {
    execFile(agent.node, cli(agent, ["auth", "status"]), { env: launchEnv(agent), timeout: 15_000, windowsHide: true }, (error, stdout) => {
      try {
        resolve(!error && JSON.parse(stdout).loggedIn === true);
      } catch {
        resolve(false);
      }
    });
  });
}

// Runs Claude Code's own login. Its tokens stay in Claude Code and never reach Pi or ARMETIQ.
async function signIn(callbacks) {
  const agent = await requireAgent(AGENT, "the Claude agent", callbacks.signal);
  return new Promise((resolve, reject) => {
    const child = spawn(agent.node, cli(agent, ["auth", "login", "--claudeai"]), {
      env: launchEnv(agent),
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const manual = new AbortController();
    const signal = callbacks.signal;
    let output = "";
    let linked = false;
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      child.kill();
    };
    const finish = () => {
      manual.abort();
      signal?.removeEventListener("abort", cancel);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    child.stdin.on("error", () => {});
    child.on("error", () => {
      finish();
      reject(new Error("Could not start Claude sign-in."));
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (linked) return;
      output = (output + chunk).slice(-8_192);
      const url = output.match(/https:\/\/[^\s\u001b]+(?=\s)/)?.[0];
      if (!url) return;
      linked = true;
      callbacks.onAuth({ url });
      // A browser callback can finish first, so this prompt must be dismissible.
      Promise.resolve(callbacks.onPrompt({ type: "manual_code", message: "Paste the code from your browser", signal: manual.signal }))
        .then((code) => {
          if (typeof code === "string" && code.trim()) child.stdin.write(`${code.trim()}\n`);
        })
        .catch(() => {});
    });
    child.on("close", async (code) => {
      finish();
      if (cancelled) reject(new Error("Sign-in cancelled."));
      else if (code === 0 && await isSignedIn(agent)) {
        // Pi needs a stored value to mark the provider connected. This marker is not a credential.
        resolve({ access: "claude-code-cli", refresh: "claude-code-cli", expires: Date.now() + 10 * 365 * 24 * 3_600_000 });
      } else reject(new Error("Claude sign-in failed."));
    });
  });
}

const signedOut = "Claude is signed out. Reconnect it in Settings, under Providers.";
const remoteSignedOut = "Claude is signed out on this PC. Reconnect it in Settings, under Providers, from a Windows workspace.";
const remoteExpired = "Claude's sign-in on this PC has expired. Send Claude a message in a Windows workspace or reconnect it in Settings, under Providers, then try again.";
// Restart the agent a minute before a passed-on token expires, so a turn never starts with it.
const TOKEN_MARGIN = 60_000;

// Claude ACP sends synthetic usage-limit frames as complete text chunks.
const usageBanner = /^(?:You've (?:hit|reached) your (?:[\w-]+ )*limit(?:\s*·.*)?|You're out of (?:usage credits|extra usage)(?:\s*·.*)?|Your org is out of usage(?:\s*·.*)?)$/i;
const usageNotice = (text) => usageBanner.test(text.trim());
const usageKey = ({ model, fastMode }) => `${model}:${Boolean(fastMode)}`;
const toolCallName = (name) => `mcp__pi__${name}`;

// The command that starts the Claude agent, and when a passed-on Windows token expires.
export async function launchClaude(signal) {
  const agent = await requireAgent(AGENT, "the Claude agent", signal);
  const env = launchEnv(agent);
  let expires = Number.POSITIVE_INFINITY;
  if (isRemote()) {
    const access = await windowsAccess();
    signal?.throwIfAborted();
    if (access && access.expiresAt > Date.now() + TOKEN_MARGIN) {
      env.CLAUDE_CODE_OAUTH_TOKEN = access.token;
      expires = access.expiresAt;
    } else if (!(await isSignedIn(agent))) {
      // Without a usable Windows sign-in, this machine's own Claude sign-in still works.
      throw new Error(access ? remoteExpired : remoteSignedOut);
    }
  }
  return { command: agent.node, args: [agent.entry], env, expires };
}

function failure(error, stderr) {
  const text = error instanceof Error && error.message !== "closed" ? error.message : "";
  // -32000 is ACP's "authentication required".
  const out = isRemote() ? remoteSignedOut : signedOut;
  if (error?.code === -32000 || /not logged in|please run \/login|authentication_error|oauth token|auth.?required/i.test(text)) {
    return out;
  }
  if (text) return /prompt is too long|context.{0,20}(limit|length)/i.test(text) ? `context_length_exceeded: ${text}` : text;
  return /log ?in|logged out|authenticat|unauthorized/i.test(stderr) ? out : "Claude stopped unexpectedly. Try again.";
}

export default async function (pi) {
  const installed = installedAgent(AGENT);
  // A remote machine offers Claude when Windows is signed in, before its agent is installed.
  const signedIn = (isRemote() && Boolean(await windowsAccess())) || (installed ? await isSignedIn(installed) : false);
  let tokenExpires = Number.POSITIVE_INFINITY;
  pi.on("session_start", (_event, ctx) => rememberUi(ctx));
  const unavailable = new Map();
  const provider = createAcpProvider({
    name: "Claude",
    checkAvailability(request) {
      const key = usageKey(request);
      const block = unavailable.get(key);
      if (block && Date.now() < block.until) throw new Error(block.message);
      unavailable.delete(key);
    },
    usageNotice,
    promptError(error, request, notice) {
      const detail = error instanceof Error ? error.message.replace(/^Internal error:\s*/i, "").trim() : "";
      const rateLimit = error?.data?.rateLimit;
      const banner = notice || (usageNotice(detail) ? detail : "");
      if (!banner && !(rateLimit?.status === "rejected" && rateLimit.overageStatus !== "allowed" &&
        rateLimit.overageStatus !== "allowed_warning")) return error;

      // Pi treats "quota exceeded" as non-retryable, even if the banner mentions a rate limit.
      const message = `Claude quota exceeded. ${banner || "Wait for usage to reset or switch providers."}`;
      if (rateLimit?.status === "rejected" && typeof rateLimit.resetsAt === "number" && Number.isFinite(rateLimit.resetsAt)) {
        // Recheck after at most 30 seconds so a credit top-up can take effect before the reset.
        const until = Math.min(rateLimit.resetsAt * 1_000, Date.now() + 30_000);
        if (until > Date.now()) unavailable.set(usageKey(request), { until, message });
      }
      return new Error(message);
    },
    async launch(signal) {
      tokenExpires = Number.POSITIVE_INFINITY;
      const { expires, ...spec } = await launchClaude(signal);
      tokenExpires = expires;
      return spec;
    },
    stale: () => Date.now() > tokenExpires - TOKEN_MARGIN,
    efforts: { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh" },
    // Claude prefixes direct MCP calls; Pi and codemode keep the original names.
    toolCallName,
    systemPrompt({ model, system, tools }) {
      if (model !== "claude-haiku-5-5" || !tools.length) return;
      const has = (name) => tools.some((tool) => tool.name === name) || system.includes(`- ${name}({`);
      const direct = "Direct: mcp__pi__<name>. Deferred: await tools.<name>(args) in codemode.";
      if (/(?:Root AGENTS\.md|Repository instructions) for this checkout only:/i.test(system)) {
        return [system, direct,
          "Checkout instructions above are already loaded. Use bash to run the authorized programs they name; do not search for them or reread instructions. Stop on failed prerequisites. Include requested file values, not paths, even when a check is denied.",
        ].join("\n");
      }
      const delegation = "Use exact numbered addresses. Start independent tasks immediately, then end your turn to receive reports. Steer pending tasks by id as soon as a dependency reports. Recovery requires the original assignment verbatim; changing it starts NEW work.";
      if (has("checkout_mcp")) {
        return [system, direct,
          "Work directly with numbered repo addresses. Use checkout_mcp for approved integrations. For symbol uses, code(action=references, symbol, path, repo) is authoritative; answer from it immediately. Read given file paths directly. Run named verification scripts with check from the checkout root; locate only if missing.",
          `When delegating: ${delegation}`,
          "For JSON output send a single bare object with exactly the requested fields. A request to report a value as a field means that field alone. Omit citations, metadata, Markdown and commentary.",
        ].join("\n");
      }
      return [
        system,
        direct,
        has("repo_work") && delegation,
        has("subagent") && "For unrelated investigations, first delegate one to mcp__pi__subagent, even when both use the same tool. Investigate only your part. New task: omit id. Send a requested busy follow-up immediately with the returned id, then unblock the worker before waiting.",
        has("grep") && "Use grep before reading logs. Exact text, including domains: {pattern:'a.b[1]',literal:true}. Copy verbatim; never escape a literal.",
        has("check") && "For validation or exit status use mcp__pi__check with program and args. Run given scripts directly. Recover clipped output from the log. Copy complete command JSON when requested.",
        has("git") && "For uncommitted changes get git diff as well as status. Inspect the patch now; do not offer to do it later.",
        has("process_status") && "PID or port: use process_status, not shell.",
        has("read_session") && "For tool histories call read_session once with {session:[id1,id2],view:'route',limit:0}. Recent failures already contain the exact diagnostics after the bracketed IDs. Do not fetch message details unless evidence is missing. For authorized day totals use session:'#yesterday' instead.",
        "Be brief. Follow output templates exactly: replace placeholders with values, preserving separators. Comma-separated means values only, no labels. For JSON output start with { or [ and end with } or ]. Preserve keys and types. Never add Markdown fences.",
      ].filter(Boolean).join("\n");
    },
    // Pi's grammar-capable providers can send raw source; MCP uses Pi's JSON schema.
    describeTool: ({ name, description, parameters }) => ({
      name,
      description: name === "codemode"
        ? `Pass raw JavaScript in the \`code\` string (no Markdown fence). In the script, tools keep their own names: tools.bash, not tools.mcp__pi__bash.\n${description}`
        : description,
      parameters,
    }),
    // Claude Code's own tools, settings, and session files stay off: Pi provides all of them.
    sessionMeta: ({ model: id, effort, tools }) => ({
      claudeCode: {
        options: {
          model: id,
          ...(effort ? { effort } : {}),
          tools: [],
          allowedTools: ["mcp__pi"],
          // Resolve short names from prompts and skills even if Claude emits them verbatim.
          toolAliases: Object.fromEntries(tools.map(({ name }) => [name, toolCallName(name)])),
          settingSources: [],
          persistSession: false,
          // claude.ai connectors would add their tools and instructions to every request; ARMETIQ manages MCP.
          env: { ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
        },
      },
    }),
    async configure(connection, sessionId, { fastMode }) {
      // A title set by the client stops the agent from spending a model call on one.
      await connection.request("session/set_title", { sessionId, title: "ARMETIQ" }).catch(() => {});
      if (fastMode) await connection.request("session/set_config_option", { sessionId, configId: "fast", value: "on" });
    },
    failure,
  });
  pi.on("session_shutdown", () => provider.close());
  pi.registerProvider("claude-code", {
    name: "Claude Code",
    baseUrl: "claude-code://cli",
    // Claude Code keeps its own sign-in. Pi only needs a value to mark the provider available.
    ...(signedIn ? { apiKey: "claude-code-cli" } : {}),
    api: "claude-code-cli",
    models,
    streamSimple: provider.streamSimple,
    oauth: {
      name: "Claude Code",
      login: signIn,
      refreshToken: async (credentials) => credentials,
      getApiKey: (credentials) => credentials.access,
    },
  });
}
