export const localPrefix = "armetiq-eval-local:v1:";

// The staged shim keeps the production registration, replacing only its executor.
export function registerLocal(pi, register) {
  register({ registerTool(tool) {
    pi.registerTool({ ...tool, async execute(_id, args, signal, _update, ctx) {
      signal?.throwIfAborted();
      const title = localPrefix + JSON.stringify({ tool: tool.name, args });
      const response = await ctx.ui.input(title);
      signal?.throwIfAborted();
      if (typeof response !== "string") throw new Error("Local fixture request cancelled.");
      const { result, error } = JSON.parse(response);
      if (error) throw new Error(error);
      return result;
    } });
  } });
}
