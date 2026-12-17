import { Type } from "typebox";

const prefix = "armetiq-ask:";
const skipped = "User skipped the question. Do not assume an answer. Continue only with what is decided, or stop and say what you need.";

const text = (value, details = {}) => ({ content: [{ type: "text", text: value }], details });

function readAnswers(raw, questions) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== questions.length) return null;
  const answers = [];
  for (const [index, entry] of parsed.entries()) {
    const question = questions[index];
    const labels = question.options.map(({ label }) => label);
    if (!Array.isArray(entry?.selected) || typeof entry.custom !== "string") return null;
    if (!entry.selected.every((label) => labels.includes(label))) return null;
    if (!question.multiple && entry.selected.length > 1) return null;
    const chosen = [...entry.selected, ...(entry.custom.trim() ? [entry.custom.trim()] : [])];
    answers.push({ question: question.question, answer: chosen.length ? chosen.join(", ") : null });
  }
  return answers;
}

export default function (pi) {
  pi.registerTool({
    name: "ask",
    label: "Ask user",
    exposure: "model-only",
    description: "Ask multiple-choice questions; wait. Free text built in; omit Other. Use submitted answers literally, even if they look like status labels. Only missing answers are undecided.",
    promptSnippet: "Ask the user a blocking multiple-choice question",
    promptGuidelines: ["Carry forward the user's decisions; do the requested work without asking again. Look up discoverable facts and choose reasonable, reversible defaults. Use ask only when progress depends on a consequential choice only the user can make. Honor required approval gates."],
    parameters: Type.Object({
      questions: Type.Array(Type.Object({
        question: Type.String({ minLength: 1, maxLength: 300 }),
        options: Type.Array(Type.Object({
          label: Type.String({ minLength: 1, maxLength: 60 }),
          description: Type.Optional(Type.String({ maxLength: 160, description: "Trade-off or consequence" })),
        }), { minItems: 2, maxItems: 6 }),
        multiple: Type.Optional(Type.Boolean({ description: "Allow several options" })),
        recommended: Type.Optional(Type.String({ minLength: 1, maxLength: 60, description: "Exact recommended option label" })),
      }), { minItems: 1 }),
    }),
    async execute(_id, { questions }, signal, _update, ctx) {
      const fail = (message) => ({ ...text(message), isError: true });
      if (!ctx.hasUI) return fail("No user interface is available to answer questions.");
      for (const { options, recommended } of questions) {
        const labels = new Set(options.map(({ label }) => label));
        if (labels.size !== options.length) return fail("Option labels must be unique.");
        if (recommended !== undefined && !labels.has(recommended)) return fail("The recommended option must match an option label.");
      }
      const payload = questions.map(({ question, options, multiple, recommended }) => ({
        question,
        multiple: multiple === true,
        recommended: recommended ?? "",
        options: options.map(({ label, description }) => ({ label, description: description ?? "" })),
      }));
      const raw = await ctx.ui.input(`${prefix}${JSON.stringify(payload)}`, undefined, { signal });
      if (signal?.aborted) return fail("The run was stopped before the user answered.");
      if (raw === undefined) return text(skipped, { answers: [] });
      const answers = readAnswers(raw, payload);
      if (!answers) return fail("The answer could not be read. Do not assume one.");
      if (answers.every(({ answer }) => answer === null)) return text(skipped, { answers: [] });
      return text(answers.map(({ question, answer }) => `Q: ${question}\nA: ${answer ?? "[Unanswered; skipped by user]"}`).join("\n"), {
        answers: answers.map(({ question, answer }) => ({ question, answer: answer ?? "Skipped" })),
      });
    },
  });
}
