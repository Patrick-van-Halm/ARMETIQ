// Staged with the Pi RPC client, never installed in the application.
export function forwardInput(worker, event) {
  if (event.type !== "extension_ui_request" || event.method !== "input" ||
      !(event.title === "armetiq-eval-inference-v1" || event.title?.startsWith("armetiq-sandbox-service:"))) return false;
  const forward = globalThis[Symbol.for("armetiq.local.relay")];
  Promise.resolve(forward(event.title, event.placeholder)).then(value => {
    worker.send({ type: "extension_ui_response", id: event.id, value });
  }).catch(() => worker.close("Worker input failed."));
  return true;
}
