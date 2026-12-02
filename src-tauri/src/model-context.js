import { readFileSync } from "node:fs";

export default function (pi) {
  async function apply(ctx) {
    const active = ctx.model;
    if (!active) return;
    const base = ctx.modelRegistry.find(active.provider, active.id);
    if (!base) return;

    let limits;
    try {
      limits = JSON.parse(readFileSync(process.env.ARMETIQ_CONTEXT_LIMITS, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }

    const tokens = Array.isArray(limits)
      ? limits.find((entry) => entry?.provider === active.provider && entry.id === active.id)?.tokens
      : undefined;
    const window = Number.isSafeInteger(tokens) && tokens >= Math.min(40_000, base.contextWindow) &&
      tokens <= base.contextWindow ? tokens : base.contextWindow;
    if (window !== active.contextWindow && !await pi.setModel({ ...active, contextWindow: window })) {
      throw new Error("Pi could not update the active model's context limit.");
    }
  }

  pi.on("session_start", async (_event, ctx) => { await apply(ctx); });
  pi.on("model_select", async (_event, ctx) => { await apply(ctx); });
  // An already open session can pick up limits changed from another session.
  pi.on("input", async (_event, ctx) => { await apply(ctx); });

  pi.registerCommand("armetiq-context-limit", {
    description: "Refresh the active model's context limit",
    handler: async (id, ctx) => {
      if (!/^armetiq-settings-[0-9a-f-]{36}$/.test(id ?? "")) return;
      try {
        await apply(ctx);
        ctx.ui.notify(`armetiq-context-limit:${id}:true`);
      } catch {
        ctx.ui.notify(`armetiq-context-limit:${id}:false`);
      }
    },
  });
}
