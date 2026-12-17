import { confirmedChatQuota, observeQuotaAttempt } from "./flow-quota.js";
import { captureQuotaAccount, usageRevision, usageSourceId } from "./provider-usage.js";
import { readJson } from "./subagent-runtime.js";

const preferenceSpeed = (preference, model) => preference?.provider === model.provider && preference.id === model.id ? preference.speed ?? "default" : "default";

// A final quota notice is scoped to the failed reply, not the next model the user selects.
export default function (pi) {
  let attempt;
  let settled;
  pi.on("agent_start", (_event, ctx) => {
    settled = undefined;
    if (!attempt && ctx.model) {
      attempt = {
        model: ctx.model,
        preference: readJson(process.env.ARMETIQ_SPEED_FILE),
        account: captureQuotaAccount(ctx.modelRegistry, ctx.model).catch(() => null),
        revision: usageRevision(ctx.model.provider),
      };
    }
  });
  pi.events.on("armetiq:usage-auth-changed", ({ provider }) => {
    if (attempt?.model.provider === provider) attempt = undefined;
    if (settled?.model.provider === provider) settled = undefined;
  });
  for (const type of ["message_update", "message_end", "tool_execution_start", "ui_prompt_start"]) {
    pi.on(type, (event) => observeQuotaAttempt(attempt, event));
  }
  pi.on("agent_settled", ({ aborted }, ctx) => {
    const finished = attempt;
    attempt = undefined;
    settled = finished;
    const model = finished?.model;
    const timestamp = finished?.failure?.timestamp;
    if (aborted || !model || ctx.model?.provider !== model.provider || ctx.model.id !== model.id || !Number.isSafeInteger(timestamp) || timestamp <= 0) return;

    // Account confirmation does not keep a finished chat busy. The renderer discards late
    // notices after a switch or another prompt, and the query is bounded independently.
    void finished.preference.then(async (preference) => {
      const speed = preferenceSpeed(preference, model);
      if (settled !== finished || usageRevision(model.provider) !== finished.revision) return;
      const quota = await confirmedChatQuota(finished, model, speed, {
        modelRegistry: ctx.modelRegistry,
        signal: AbortSignal.timeout(2_500),
        hasPendingMessages: () => ctx.hasPendingMessages(),
      });
      if (!quota) return;
      const currentSpeed = preferenceSpeed(await readJson(process.env.ARMETIQ_SPEED_FILE), model);
      if (settled === finished && currentSpeed === speed && usageRevision(model.provider) === finished.revision) {
        ctx.ui.notify(`armetiq-chat-quota:${JSON.stringify({ provider: model.provider, model: model.id, timestamp, speed,
          sourceId: usageSourceId(), revision: finished.revision, ...quota })}`);
      }
    }).catch(() => {
      // An unavailable account reading leaves the original error in place.
    });
  });
}
