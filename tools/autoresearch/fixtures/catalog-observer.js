// Observe registration, including deferred tools. Do not change the prompt or active tool set.
export default function catalogObserver(pi) {
  pi.on("before_agent_start", (_event, ctx) => {
    ctx.ui.notify(`armetiq-eval-tools:${JSON.stringify(pi.getAllTools().map(tool => tool.name))}`);
  });
}
