import { Type } from "typebox";

const name = "armetiq_loop_verdict";

export default function (pi) {
  pi.registerTool({
    name,
    label: "Loop verdict",
    description: "Submit the final verdict for the current loop validation after checking the evidence. Use done=false if the condition fails or evidence is insufficient.",
    exposure: "model-only",
    defaultActive: false,
    constrainedSampling: true,
    parameters: Type.Object({
      done: Type.Boolean({ description: "True only if the validation condition is verified." }),
    }, { additionalProperties: false }),
    async execute(_id, { done }) {
      return {
        content: [{ type: "text", text: done ? "Condition verified." : "Condition not verified." }],
        details: { done },
        terminate: true,
      };
    },
  });

  pi.on("before_agent_start", (event) => {
    const active = pi.getActiveTools();
    const wantsVerdict = event.messageType === "user" && event.prompt.startsWith("Validation question:\n");
    if (wantsVerdict && !active.includes(name)) pi.setActiveTools([...active, name]);
    else if (!wantsVerdict && active.includes(name)) pi.setActiveTools(active.filter((tool) => tool !== name));
  });
}
