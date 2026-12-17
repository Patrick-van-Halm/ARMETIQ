import { SettingsManager } from "@earendil-works/pi-coding-agent";

const overload = /\boverload(?:ed)?\b|\b(?:503|529)\b/i;

export default function (pi) {
  const settings = SettingsManager.prototype;
  const original = settings.getRetrySettings;
  // Use Pi's cancellation, history recovery and retry events. Capping its backoff gives 5, 10, 15 seconds.
  function overloadSettings() {
    return { ...original.call(this), maxRetries: 3, baseDelayMs: 5_000, maxAgentDelayMs: 15_000 };
  }
  function restore() {
    if (settings.getRetrySettings === overloadSettings) settings.getRetrySettings = original;
  }
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant") return;
    if (message.stopReason === "error" && overload.test(message.errorMessage ?? "")) {
      settings.getRetrySettings = overloadSettings;
    } else {
      restore();
    }
  });
  pi.on("agent_settled", restore);
  pi.on("session_shutdown", restore);
}
