export type LoopPlan = {
  prompts: { id: string; text: string }[];
  mode: "manual" | "validated";
  question: string;
};

export type LoopStep = {
  prompts: string[];
  question: string | null;
  index: number;
  pass: number;
  cancelled?: boolean;
  retry?: boolean;
};

export const emptyLoopPlan: LoopPlan = {
  prompts: [{ id: "first", text: "" }],
  mode: "manual",
  question: "",
};

export function firstLoopStep(plan: LoopPlan): LoopStep | null {
  const prompts = plan.prompts.map(({ text }) => text.trim());
  const question = plan.mode === "validated" ? plan.question.trim() : null;
  if (!prompts.length || prompts.some((text) => !text) || question === "")
    return null;
  return { prompts, question, index: 0, pass: 1 };
}

export function settleLoop(loop: LoopStep, event: Record<string, unknown>) {
  if (loop.cancelled) return null;
  if (event.type !== "agent_settled")
    return { error: "Loop stopped: a prompt did not start an assistant run." };
  if (loop.index === loop.prompts.length) {
    if (event.loopValidated === true)
      return {
        notice: {
          message: `Loop validated after ${loop.pass} ${loop.pass === 1 ? "pass" : "passes"}.`,
          urgent: false,
          loop: true,
        },
      };
    if (event.loopValidated !== false)
      return loop.retry
        ? {
            error:
              "Loop stopped: the model did not provide a clear verdict after retrying.",
          }
        : { ...loop, retry: true };
  }
  const index = loop.index + 1;
  const steps = loop.prompts.length + (loop.question ? 1 : 0);
  return index < steps
    ? { ...loop, index }
    : { ...loop, index: 0, pass: loop.pass + 1, retry: false };
}
