import { execFile, spawn } from "node:child_process";
import { installedAgent, rememberUi, requireAgent } from "./acp-agents.js";
import { createAcpProvider } from "./acp-provider.js";

// Claude runs through claude-agent-acp. ARMETIQ installs it, with its own Node.js, the first
// time Claude is used, and keeps it up to date from then on.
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
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "ARMETIQ_AGENTS_FILE"]) {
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

function isSignedIn(agent) {
  return new Promise((resolve) => {
    execFile(agent.node, cli(agent, ["auth", "status"]), { env: agentEnv(), timeout: 15_000, windowsHide: true }, (error, stdout) => {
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
      env: agentEnv(),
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

// Claude ACP sends synthetic usage-limit frames as complete text chunks.
const usageBanner = /^(?:You've (?:hit|reached) your (?:[\w-]+ )*limit(?:\s*·.*)?|You're out of (?:usage credits|extra usage)(?:\s*·.*)?|Your org is out of usage(?:\s*·.*)?)$/i;
const usageNotice = (text) => usageBanner.test(text.trim());
const usageKey = ({ model, fastMode }) => `${model}:${Boolean(fastMode)}`;

function failure(error, stderr) {
  const text = error instanceof Error && error.message !== "closed" ? error.message : "";
  // -32000 is ACP's "authentication required".
  if (error?.code === -32000 || /not logged in|please run \/login|authentication_error|oauth token|auth.?required/i.test(text)) {
    return signedOut;
  }
  if (text) return /prompt is too long|context.{0,20}(limit|length)/i.test(text) ? `context_length_exceeded: ${text}` : text;
  return /log ?in|logged out|authenticat|unauthorized/i.test(stderr) ? signedOut : "Claude stopped unexpectedly. Try again.";
}

export default async function (pi) {
  const installed = installedAgent(AGENT);
  const signedIn = installed ? await isSignedIn(installed) : false;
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
      const agent = await requireAgent(AGENT, "the Claude agent", signal);
      return { command: agent.node, args: [agent.entry], env: agentEnv() };
    },
    efforts: { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh" },
    // Pi's grammar-capable providers can send raw source; MCP uses Pi's JSON schema.
    describeTool: ({ name, description, parameters }) => ({
      name,
      // Claude sees Pi's tools as mcp__pi__<name>; inside a script they keep their own names.
      description: name === "codemode"
        ? `Pass raw JavaScript in the \`code\` string (no Markdown fence). In the script, tools keep their own names: tools.bash, not tools.mcp__pi__bash.\n${description}`
        : description,
      parameters,
    }),
    // Claude Code's own tools, settings, and session files stay off: Pi provides all of them.
    sessionMeta: ({ model: id, effort }) => ({
      claudeCode: {
        options: {
          model: id,
          ...(effort ? { effort } : {}),
          tools: [],
          allowedTools: ["mcp__pi"],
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
