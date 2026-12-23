import { spawn } from "node:child_process";

const storageUnavailable = "Secure credential storage is unavailable. Restart ARMETIQ and try again.";
const bridgeUnavailable = "Provider sign-in is unavailable with this Pi engine version. Update ARMETIQ and try again.";
const cancelled = "Sign-in cancelled.";

class VaultError extends Error {
  constructor() {
    super(storageUnavailable);
  }
}

export function callVault(exe, request, env = process.env) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new VaultError());
    const child = spawn(exe, ["--armetiq-credential-vault"], {
      env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      timeout: 10_000,
    });
    let output = "";
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > 1024 * 1024) {
        fail();
        child.kill();
      }
    });
    child.on("close", (code) => {
      try {
        if (code !== 0) return fail();
        const reply = JSON.parse(output);
        if (reply?.ok !== true || !Object.hasOwn(reply, "value")) return fail();
        resolve(reply.value);
      } catch {
        fail();
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}

function isCredentialType(type) {
  return type === "api_key" || type === "oauth";
}

function createOverlay(exe, fallback) {
  const writes = new Map();
  let listing;

  function listVault() {
    // Pi checks all providers in parallel on refresh. Share the in-flight list, not a cache.
    return listing ??= callVault(exe, { op: "list" }).then((entries) => {
      if (!Array.isArray(entries) || !entries.every((entry) =>
        typeof entry?.providerId === "string" && isCredentialType(entry.type))) throw new VaultError();
      return entries;
    }).finally(() => { listing = undefined; });
  }

  async function readVault(provider) {
    const credential = await callVault(exe, { op: "read", provider });
    if (credential !== null && !isCredentialType(credential?.type)) throw new VaultError();
    return credential;
  }

  function serializeWrite(provider, run) {
    const operation = (writes.get(provider) ?? Promise.resolve()).then(run);
    const tail = operation.catch(() => {});
    writes.set(provider, tail);
    void tail.then(() => { if (writes.get(provider) === tail) writes.delete(provider); });
    return operation;
  }

  return {
    checkVault: listVault,
    async origin(provider, managed) {
      if (managed.some((entry) => entry.providerId === provider)) return "managed";
      if ((await fallback.list().catch(() => [])).some((entry) => entry.providerId === provider)) return "pi";
      return "external";
    },
    removeManaged(provider) {
      return serializeWrite(provider, () => callVault(exe, { op: "remove", provider }));
    },
    async read(provider, options) {
      options?.signal?.throwIfAborted();
      const entries = await listVault().catch(() => []);
      options?.signal?.throwIfAborted();
      if (entries.some((entry) => entry.providerId === provider)) {
        const credential = await readVault(provider);
        options?.signal?.throwIfAborted();
        if (credential !== null) return credential;
      }
      return fallback.read(provider, options);
    },
    async list(options) {
      options?.signal?.throwIfAborted();
      const [legacy, secured] = await Promise.all([fallback.list(options), listVault().catch(() => [])]);
      options?.signal?.throwIfAborted();
      return [...new Map([...legacy, ...secured].map((entry) => [entry.providerId, entry])).values()];
    },
    async modify(provider, update, options) {
      return serializeWrite(provider, async () => {
        const signal = options?.signal;
        signal?.throwIfAborted();
        const current = (await readVault(provider)) ?? (await fallback.read(provider, options));
        signal?.throwIfAborted();
        const credential = await update(current);
        signal?.throwIfAborted();
        if (credential === undefined) return current;
        if (!isCredentialType(credential?.type) ||
          await callVault(exe, { op: "write", provider, credential }) !== null) throw new VaultError();
        return credential;
      });
    },
    async delete() {
      throw new Error("The ARMETIQ credential vault does not support removing credentials.");
    },
  };
}

function emit(ctx, event) {
  ctx.ui.notify(`armetiq-auth:${JSON.stringify(event)}`);
}

function progress(ctx, event) {
  const update = { kind: "progress", message: "Waiting for the provider to finish sign-in." };
  if (event.type === "auth_url") {
    update.message = "Open your browser to sign in, then return to ARMETIQ.";
    update.url = event.url;
  } else if (event.type === "device_code") {
    update.message = "Copy this code, then open your browser and enter it on the provider’s sign-in page.";
    update.url = event.verificationUri;
    update.code = event.userCode;
  } else if (event.type === "info" && event.links?.[0]) {
    update.message = "Open the provider website for sign-in instructions.";
    update.url = event.links[0].url;
  }
  emit(ctx, update);
}

function loginMethods(provider) {
  return [
    ["api_key", "API key", provider.auth?.apiKey],
    ["oauth", "Sign in with an account", provider.auth?.oauth],
  ].filter(([id, , method]) => typeof method?.login === "function" &&
    // Claude Code runs on the CLI's subscription sign-in, never on a pasted API key.
    (provider.id !== "claude-code" || id === "oauth"));
}

export default function (pi) {
  // Remote engines pin agent versions at launch; the host only needs to refresh sessions using one.
  if (process.env.ARMETIQ_REMOTE_AGENTS) {
    const reportProvider = (_event, ctx) => {
      ctx.ui.notify(`armetiq-active-provider:${ctx.model?.provider ?? ""}`);
    };
    pi.on("session_start", reportProvider);
    pi.on("model_select", reportProvider);
  }

  const exe = process.env.ARMETIQ_VAULT_EXE;
  if (!exe) return;

  let installed;
  let active;
  // Stored sign-ins load when a session starts; model lists are incomplete until then.
  let loading;
  const hasOverlay = (runtime) => installed?.runtime === runtime && installed?.store === runtime?.credentials?.store && !!installed;

  pi.on("session_start", async (_event, ctx) => {
    try {
      // Pi 1.6.0 uses TypeScript private properties; never fall back to Pi's plaintext writes.
      const runtime = ctx.modelRegistry?.runtime;
      const credentials = runtime?.credentials;
      if (!["login", "getProviders", "getAvailableSnapshot", "refresh"].every((key) =>
        typeof runtime?.[key] === "function")) return;
      if (!hasOverlay(runtime)) {
        const slot = Object.getOwnPropertyDescriptor(credentials ?? {}, "store");
        const fallback = slot?.value;
        if (!slot?.writable || !["read", "list", "modify", "delete"].every((key) =>
          typeof fallback?.[key] === "function")) return;
        const store = createOverlay(exe, fallback);
        credentials.store = store;
        if (credentials.store !== store) return;
        installed = { runtime, store };
      }
      loading = runtime.refresh({ allowNetwork: false });
      await loading;
    } catch {
      // Suppress upstream errors. The command checks the overlay and vault before prompting.
    }
  });

  pi.on("session_shutdown", () => active?.abort());
  pi.registerCommand("armetiq-cancel-auth", {
    description: "Cancel provider sign-in",
    handler: async (args) => {
      const stage = args?.trim();
      if (stage) active?.back(stage);
      else active?.abort();
    },
  });

  pi.registerCommand("armetiq-providers", {
    description: "List model providers for ARMETIQ settings",
    handler: async (args, ctx) => {
      const [requestId, action, id] = (args ?? "").trim().split(/\s+/);
      if (!/^armetiq-settings-[0-9a-f-]{36}$/.test(requestId)) return;
      const respond = (value) => ctx.ui.notify(`armetiq-providers:${requestId}:${JSON.stringify(value)}`);
      const runtime = ctx.modelRegistry?.runtime;
      if (action === "mcp-status") {
        // Observe the active checkout only; this does not launch a server or call a tool.
        const tools = pi.getAllTools();
        return respond(pi.getMcpServers().map(({ name, config }) => ({
          name,
          enabled: config.enabled !== false,
          tools: tools.filter((tool) => tool.name.startsWith(`mcp__${name.replaceAll("-", "_")}__`)).length,
        })));
      }
      if (action === "refresh" || action === "disconnect") {
        try {
          if (action === "disconnect") {
            if (!hasOverlay(runtime)) return respond({ error: bridgeUnavailable });
            if (!id || !(await installed.store.checkVault()).some((entry) => entry.providerId === id)) {
              return respond({ error: "No ARMETIQ-managed credential was found for this provider." });
            }
            await installed.store.removeManaged(id);
            pi.events.emit("armetiq:usage-auth-changed", { provider: id });
          }
          await loading?.catch(() => {});
          await runtime.refresh({ allowNetwork: false });
          return respond({ ok: true });
        } catch {
          return respond({ error: action === "refresh" ? "Could not refresh available models." : "Could not finish disconnecting the provider. Refresh models to check its current state." });
        }
      }
      const connected = new Set(runtime.getAvailableSnapshot().map((model) => model.provider));
      const canLogin = hasOverlay(runtime);
      const managed = canLogin ? await installed.store.checkVault().catch(() => []) : [];
      const providers = await Promise.all(runtime.getProviders()
        .filter((provider) => connected.has(provider.id) || managed.some((entry) => entry.providerId === provider.id))
        .map(async (provider) => ({
          id: provider.id,
          name: provider.name,
          canConnect: canLogin && loginMethods(provider).length > 0,
          origin: canLogin ? await installed.store.origin(provider.id, managed) : "external",
        })));
      respond(providers.sort((a, b) => a.name.localeCompare(b.name)));
    },
  });

  pi.registerCommand("armetiq-connect", {
    description: "Connect a model provider using secure credential storage",
    handler: async (args, ctx) => {
      if (active) return;
      const controller = new AbortController();
      let step = new AbortController();
      let path = [];
      let rewind;
      active = {
        abort: () => controller.abort(),
        back: (stage) => {
          if (rewind || !path.some((entry) => entry.stage === stage)) return;
          rewind = stage;
          step.abort();
        },
      };
      const result = (success, message) => emit(ctx, { kind: "result", success, message });
      let method;
      let hadActiveModel;
      let provider;
      try {
        const runtime = ctx.modelRegistry?.runtime;
        if (!hasOverlay(runtime)) return result(false, bridgeUnavailable);
        await installed.store.checkVault();
        controller.signal.throwIfAborted();

        const providers = new Map(runtime.getProviders().filter((provider) => loginMethods(provider).length)
          .map((provider) => [`${provider.name} (${provider.id})`, provider])
          .sort(([a], [b]) => a.localeCompare(b)));
        if (!providers.size) return result(false, "No installed providers support interactive sign-in.");
        const requested = args?.trim();
        const fixed = requested ? [...providers.values()].find((entry) => entry.id === requested) : undefined;
        if (requested && !fixed) return result(false, "Provider is no longer available. Try again.");
        provider = fixed ?? (providers.size === 1 ? providers.values().next().value : undefined);

        for (;;) {
          step = new AbortController();
          const signal = AbortSignal.any([controller.signal, step.signal]);
          const accepted = (value, promptSignal = signal) => {
            // The provider can dismiss its manual input when a browser callback wins.
            promptSignal.throwIfAborted();
            if (typeof value !== "string") controller.abort();
            signal.throwIfAborted();
            return value;
          };
          const choose = (title, options) => ctx.ui.select(title, options, { signal });
          const showStep = (message, entries) => {
            path = entries;
            emit(ctx, { kind: "step", message, path });
          };
          try {
            const providerEntry = !fixed && providers.size > 1 && provider
              ? [{ stage: "provider", label: provider.name }]
              : [];
            if (!provider) {
              showStep("Loading providers…", []);
              provider = providers.get(accepted(await choose("Choose a provider", [...providers.keys()])));
              if (!provider) return result(false, "Provider is no longer available. Try again.");
              continue;
            }
            const methods = loginMethods(provider);
            if (!methods.length) return result(false, "Provider is no longer available. Try again.");
            if (methods.length === 1) {
              method = methods[0][0];
            } else if (!method) {
              showStep("Loading sign-in options…", providerEntry);
              const label = accepted(await choose(`Choose a sign-in method for ${provider.name}`, methods.map(([, name]) => name)));
              method = methods.find(([, name]) => name === label)?.[0];
              if (!method) return result(false, "Sign-in method is no longer available. Try again.");
              continue;
            }
            if (!methods.some(([id]) => id === method)) return result(false, "Sign-in method is no longer available. Try again.");
            if (!hasOverlay(runtime)) return result(false, bridgeUnavailable);

            const methodLabel = methods.find(([id]) => id === method)[1];
            showStep("Starting provider sign-in.", [
              ...providerEntry,
              ...(methods.length > 1 ? [{ stage: "method", label: methodLabel }] : []),
            ]);
            const current = ctx.model;
            hadActiveModel = runtime.getAvailableSnapshot().some((model) =>
              model.provider === current?.provider && model.id === current?.id);
            await runtime.login(provider.id, method, {
              signal,
              prompt: async (prompt) => {
                const promptSignal = prompt.signal ? AbortSignal.any([signal, prompt.signal]) : signal;
                promptSignal.throwIfAborted();
                if (prompt.type === "select") {
                  const label = await ctx.ui.select(prompt.message, prompt.options.map((option) => option.label), { signal: promptSignal });
                  return accepted(prompt.options.find((option) => option.label === label)?.id, promptSignal);
                }
                const secret = prompt.type === "secret" || prompt.type === "manual_code";
                const title = secret ? `armetiq-auth-secret:${prompt.message}` : prompt.message;
                return accepted(await ctx.ui.input(title, undefined, { signal: promptSignal }), promptSignal);
              },
              notify: (event) => { if (!signal.aborted) progress(ctx, event); },
            });
            pi.events.emit("armetiq:usage-auth-changed", { provider: provider.id });
            break;
          } catch (error) {
            if (!rewind || controller.signal.aborted) throw error;
            method = undefined;
            if (rewind === "provider") provider = undefined;
            rewind = undefined;
          }
        }
        path = [];
        const { signal } = controller;

        if (!signal.aborted && !hadActiveModel) {
          try {
            const model = runtime.getAvailableSnapshot().find((model) => model.provider === provider.id);
            if (model && await pi.setModel(model)) return result(true, "Provider connected.");
          } catch {
            // The credential is already saved; model selection is best effort.
          }
          return result(true, "Provider connected. Choose a model manually.");
        }
        result(true, "Provider connected.");
      } catch (error) {
        if (error?.name === "CredentialSynchronizationError") {
          if (provider) pi.events.emit("armetiq:usage-auth-changed", { provider: provider.id });
          return result(true, "Sign-in saved. Restart the session to refresh available models.");
        }
        if (controller.signal.aborted) return result(false, cancelled);
        if (error instanceof VaultError || error?.cause instanceof VaultError) return result(false, storageUnavailable);
        result(false, method === "api_key" ? "Sign-in failed. Check your API key and try again."
          : method === "oauth" ? "Sign-in failed. Close any other sign-in attempt and try again."
          : "Could not start provider sign-in. Restart ARMETIQ and try again.");
      } finally {
        active = undefined;
      }
    },
  });
}
