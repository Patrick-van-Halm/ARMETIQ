import { readFileSync } from "node:fs";

export default function (pi) {
  pi.on("session_start", (_event, ctx) => {
    // Remote sessions get their servers inline; their settings files stay on Windows.
    const inline = process.env.ARMETIQ_EXTERNAL_MCP_JSON;
    const file = process.env.ARMETIQ_EXTERNAL_MCP;
    if (!(inline || file) || typeof pi.registerMcpServer !== "function") return;
    const { user, workspace } = JSON.parse(inline || readFileSync(file, "utf8"));
    // ARMETIQ already checks approval for each entry, independently of Pi project trust.
    for (const [name, config] of Object.values({ ...user, ...workspace })) {
      if (!config || name.toLowerCase() === "armetiq") continue;
      try {
        pi.registerMcpServer(name, config);
      } catch {
        // A conflicting extension or unsupported definition must not block other servers.
        ctx.ui.notify(`Could not register external MCP server: ${name}.`, "warning");
      }
    }
  });
}
