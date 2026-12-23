import { Type } from "typebox";

const name = "armetiq_loop_verdict";

// Only arm on direct instructions, not historical messages or formal validation prompts.
function loopRequest(text) {
  if (/^Validation (?:question|retry):\n/.test(text)) return;
  const directive = /(?:^|\b(?:and|then)\s+)(?:please )?(?:keep looping\b|(?:do not stop|don['’]t stop|never stop|continue|keep|loop|repeat|retry|iterate|rerun|run|test|fix|work)\b.*?\buntil\s+\S)/i;
  for (const sentence of text.split(/[.!?;]\s+|\n/)) {
    const request = sentence.trim().replace(/^(?:(?:can|could|would) you |i want you to )/i, "");
    if (directive.test(request)) return sentence.slice(0, 1200);
  }
}

const terminal = /^(?:Loop verified|Loop blocked|Loop superseded):\s*\S.+$/i;
const guidance = "For an explicit repeat-until request, keep working through milestones, including passing intermediate checks. Never offer remaining required work as optional. End with 'Loop verified: <evidence for the whole condition>', 'Loop blocked: <specific dependency or approval needed>', or 'Loop superseded: <new user instruction>'. Respect newer instructions and permission limits.";

function continueLoop(pi) {
  let goal;
  let reminded = false;
  const reset = () => {
    goal = undefined;
    reminded = false;
  };
  pi.on("agent_settled", reset);
  pi.on("message_start", ({ message }) => {
    if (message.role !== "user") return;
    const text = typeof message.content === "string" ? message.content
      : message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
    if (/^(?:please )?(?:stop|pause|cancel)\b/i.test(text.trim())) return reset();
    const request = loopRequest(text);
    if (request) {
      goal = request;
      reminded = false;
    }
  });
  pi.on("turn_end", (event, ctx) => {
    if (!goal || event.outcome !== "completed" || ctx.signal?.aborted) return;
    // Rearm after work, never spin on repeated text-only replies.
    if (event.toolResults.length) {
      reminded = false;
      return;
    }
    if (event.continue || ctx.hasPendingMessages() || event.message.stopReason !== "stop") return;
    const last = event.message.content.filter(block => block.type === "text").at(-1)?.text.trim().split("\n").at(-1);
    if (reminded || terminal.test(last)) return reset();
    reminded = true;
    return {
      entries: [...event.entries, {
        type: "custom_message", customType: "armetiq-loop-check", display: false,
        content: `Check the original request (${JSON.stringify(goal)}) against the evidence. ${guidance} If unfinished and unblocked, take the next concrete action now.`,
      }],
      continue: true,
    };
  });
}

export default function (pi) {
  const worker = process.env.ARMETIQ_SUBAGENT_ROLE === "worker";
  if (!worker) continueLoop(pi);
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
    if (!worker && event.messageType === "user" && loopRequest(event.prompt)) {
      event.systemPromptOptions.sections ??= {};
      event.systemPromptOptions.sections.loop = guidance;
    }
    const active = pi.getActiveTools();
    const wantsVerdict = event.messageType === "user" && event.prompt.startsWith("Validation question:\n");
    if (wantsVerdict && !active.includes(name)) pi.setActiveTools([...active, name]);
    else if (!wantsVerdict && active.includes(name)) pi.setActiveTools(active.filter((tool) => tool !== name));
  });
}
