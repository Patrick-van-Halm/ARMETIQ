import type { ChatImage } from "./chat-image";

export type Workspace = {
  selectedPath: string;
  root: string;
  mainRoot: string;
  branch: string | null;
  initialized: boolean;
  linked: boolean;
  stackName?: string;
  stackRepos?: string[];
};

type SessionSummary = {
  id: string;
  title: string;
  updatedAt: number;
  lastMessageAt: number | null;
  lastUserMessageAt: number | null;
  empty: boolean;
  archived: boolean;
};
export type CheckoutSessions = {
  root: string;
  branch: string | null;
  sessions: SessionSummary[];
  worktreeAction?: "delete" | "cleanup";
};
export type AssistantAuthor = {
  provider: string | null;
  model: string;
  effort: string | null;
};

export type ChatMessage = {
  kind: "message";
  id: string;
  role: "user" | "assistant";
  text: string;
  author: AssistantAuthor | null;
  images?: ChatImage[];
  progress?: boolean;
  /** Sent mid-run to redirect the agent. */
  steered?: boolean;
  /** Pi's message timestamp in ms; assistant messages record when the reply began. */
  sentAt?: number;
  /** Rough token count of the visible text. */
  tokens?: number;
};
export type ToolActivity = {
  kind: "tool";
  id: string;
  name: string;
  status: "Running" | "Finished" | "Failed" | "Interrupted";
  args: Record<string, unknown> | undefined;
  output: string | undefined;
  answers?: { question: string; answer: string }[];
  subagent?: SubagentRun;
  startedAt?: number | undefined;
  endedAt?: number | undefined;
  durationMs?: number | undefined;
  children?: ToolActivity[] | undefined;
};
export type SubagentRun = {
  id: string;
  name?: string;
  model: string;
  effort?: string;
  speed?: "default" | "fast" | "ultrafast";
  tokens?: number;
  transcript: SubagentEntry[];
};
/** `id` pairs a subagent's tool call with its result. */
export type SubagentEntry = {
  role: string;
  text: string;
  id?: string;
  nested?: Pick<
    ToolActivity,
    "status" | "startedAt" | "output" | "durationMs"
  > & { parentId: string };
};
/** Marks where Pi compacted earlier context. */
export type CompactionMarker = {
  kind: "compaction";
  id: string;
  tokensBefore: number | null;
};
export type TimelineItem = ChatMessage | ToolActivity | CompactionMarker;

export function compactionMarker(tokensBefore: unknown): CompactionMarker {
  return {
    kind: "compaction",
    id: crypto.randomUUID(),
    tokensBefore:
      typeof tokensBefore === "number" && Number.isSafeInteger(tokensBefore)
        ? tokensBefore
        : null,
  };
}
export type DialogAnswer =
  | { value: string }
  | { confirmed: boolean }
  | { cancelled: true };
export type PiDialog = {
  id: string;
  title: string;
  expiresAt?: number;
} & (
  | { method: "select"; options: { id: string; value: string }[] }
  | { method: "confirm"; message: string }
  | { method: "input"; placeholder: string; secret: boolean }
  | { method: "editor"; prefill: string }
  | { method: "ask"; questions: AskQuestion[] }
);
export type AskDialog = Extract<PiDialog, { method: "ask" }>;
type AskQuestion = {
  question: string;
  multiple: boolean;
  options: { label: string; description: string }[];
};

const askPrefix = "armetiq-ask:";

function readAskQuestions(title: unknown): AskQuestion[] | null {
  if (typeof title !== "string" || !title.startsWith(askPrefix)) return null;
  try {
    const value: unknown = JSON.parse(title.slice(askPrefix.length));
    if (!Array.isArray(value) || !value.length) return null;
    const questions = value.flatMap((entry: unknown): AskQuestion[] => {
      const item = record(entry);
      if (typeof item?.question !== "string" || !Array.isArray(item.options))
        return [];
      const options = item.options.flatMap((choice: unknown) => {
        const option = record(choice);
        return typeof option?.label === "string"
          ? [
              {
                label: option.label,
                description:
                  typeof option.description === "string"
                    ? option.description
                    : "",
              },
            ]
          : [];
      });
      return options.length
        ? [
            {
              question: item.question,
              multiple: item.multiple === true,
              options,
            },
          ]
        : [];
    });
    return questions.length === value.length ? questions : null;
  } catch {
    return null;
  }
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function readTimestamp(value: unknown): number | undefined {
  return typeof value === "number" && value > 0 && value <= 8.64e15
    ? value
    : undefined;
}

/** About four characters per token for typical English and code. */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function errorText(error: unknown, fallback: string): string {
  const text = typeof error === "string" ? error : record(error)?.message;
  return typeof text === "string" && text.trim() ? text : fallback;
}

export function chatMessage(
  role: ChatMessage["role"],
  text: string,
  author: AssistantAuthor | null = null,
): ChatMessage {
  return { kind: "message", id: crypto.randomUUID(), role, text, author };
}

export function readAssistantAuthor(
  value: unknown,
  fallback: AssistantAuthor | null = null,
): AssistantAuthor | null {
  const message = record(value);
  const model =
    (typeof message?.model === "string" && message.model.trim()) ||
    fallback?.model;
  if (!model) return null;
  const provider =
    (typeof message?.provider === "string" && message.provider.trim()) ||
    (model === fallback?.model ? fallback.provider : null);
  const effort = [message?.thinkingLevel, message?.providerThinkingLevel].find(
    (level): level is string =>
      typeof level === "string" && Boolean(level.trim()),
  );
  return {
    provider,
    model,
    effort:
      effort?.trim() ??
      (model === fallback?.model && provider === fallback.provider
        ? fallback.effort
        : null),
  };
}

export function readMessage(
  value: unknown,
  fallback: AssistantAuthor | null = null,
  streamedText = "",
): ChatMessage | undefined {
  const message = record(value);
  if (message?.role !== "user" && message?.role !== "assistant")
    return undefined;

  const { role, content } = message;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .flatMap((part: unknown) => {
              const block = record(part);
              return block?.type === "text" && typeof block.text === "string"
                ? [block.text]
                : [];
            })
            .join("\n\n")
        : "";
  const images: ChatImage[] = [];
  if (role === "user" && Array.isArray(content)) {
    for (const part of content) {
      const block = record(part);
      if (
        block?.type === "image" &&
        typeof block.data === "string" &&
        (block.mimeType === "image/png" || block.mimeType === "image/jpeg")
      )
        images.push({ data: block.data, mimeType: block.mimeType });
    }
  }
  // Hide the model-only guidance attached to session mentions.
  const shownText =
    role === "user"
      ? text.replace(
          /\n\n<armetiq_session_mentions>[\s\S]*<\/armetiq_session_mentions>$/,
          "",
        )
      : text;
  const visibleText = shownText || (role === "assistant" ? streamedText : "");
  if (!visibleText && !images.length) return undefined;
  const sentAt = readTimestamp(message.timestamp);
  return {
    ...chatMessage(
      role,
      visibleText,
      role === "assistant" ? readAssistantAuthor(message, fallback) : null,
    ),
    ...(images.length > 0 && { images }),
    ...(sentAt !== undefined && { sentAt }),
    tokens: estimateTokens(visibleText),
    ...(role === "assistant" &&
      message.stopReason === "toolUse" && { progress: true }),
  };
}

export function readToolOutput(result: unknown): string | undefined {
  const content = record(result)?.content;
  if (!Array.isArray(content)) return undefined;
  return content
    .flatMap((value: unknown) => {
      const block = record(value);
      if (block?.type === "text" && typeof block.text === "string")
        return [block.text];
      if (block?.type === "image") return ["[Image output not shown]"];
      return [];
    })
    .join("\n\n");
}

export function readAskAnswers(result: unknown) {
  const answers = record(record(result)?.details)?.answers;
  if (!Array.isArray(answers) || !answers.length) return {};
  return {
    answers: answers.flatMap((value: unknown) => {
      const entry = record(value);
      return typeof entry?.question === "string" &&
        typeof entry.answer === "string"
        ? [{ question: entry.question, answer: entry.answer }]
        : [];
    }),
  };
}

function readNestedSubagentCall(value: unknown): SubagentEntry["nested"] {
  const call = record(value);
  const status = call?.status;
  if (
    typeof call?.parentId !== "string" ||
    !call.parentId ||
    (status !== "Running" && status !== "Finished" && status !== "Failed")
  )
    return undefined;
  return {
    parentId: call.parentId,
    status,
    startedAt: readDuration(call.startedAt),
    output: typeof call.output === "string" ? call.output : undefined,
    durationMs: readDuration(call.durationMs),
  };
}

/** The subagent conversation a `subagent` tool result carries in its details. */
export function readSubagent(result: unknown): { subagent?: SubagentRun } {
  const run = record(record(record(result)?.details)?.subagent);
  if (
    typeof run?.id !== "string" ||
    typeof run.model !== "string" ||
    !Array.isArray(run.transcript)
  )
    return {};
  const transcript = run.transcript.flatMap<SubagentEntry>((value: unknown) => {
    const entry = record(value);
    if (typeof entry?.role !== "string" || typeof entry.text !== "string")
      return [];
    const { id } = entry;
    const nested = readNestedSubagentCall(entry.nested);
    if (
      entry.nested !== undefined &&
      (entry.role !== "tool" || !nested || typeof id !== "string" || !id)
    )
      return [];
    return [
      {
        role: entry.role,
        text: entry.text,
        ...(typeof id === "string" && id && { id }),
        ...(nested && { nested }),
      },
    ];
  });
  const { effort, name, speed, tokens } = run;
  return {
    subagent: {
      id: run.id,
      ...(typeof name === "string" && name.trim() && { name: name.trim() }),
      model: run.model,
      ...(typeof effort === "string" && effort.trim() && { effort }),
      ...((speed === "default" ||
        speed === "fast" ||
        speed === "ultrafast") && {
        speed,
      }),
      ...(typeof tokens === "number" &&
        Number.isSafeInteger(tokens) &&
        tokens >= 0 && { tokens }),
      transcript,
    },
  };
}

export function readDuration(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

export function claudeLimitSummary(text: string | null): string | null {
  const match = text
    ?.trim()
    .match(
      /^(?:Claude quota exceeded\.\s*)?you['’]ve (?:hit|reached) your (?:(\d+)[- ]hour|weekly) limit\b(.*)/is,
    );
  if (!match) return null;
  const [, hours, details = ""] = match;
  const limit = hours ? `${hours}h limit` : "Weekly limit";
  return limit + details.replace(/^(\s*·\s*)resets\b/i, "$1Resets");
}

export function claudeLimitReply(items: TimelineItem[]): string | null {
  const last = items.at(-1);
  return last?.kind === "message" &&
    last.role === "assistant" &&
    last.author?.provider === "claude-code"
    ? claudeLimitSummary(last.text)
    : null;
}

export function streamText(blocks: Record<number, string>): string {
  return Object.values(blocks).join("\n\n");
}

export function readDialog(
  event: Record<string, unknown>,
): PiDialog | undefined {
  if (typeof event.id !== "string" || !event.id) return undefined;
  const base = {
    id: event.id,
    title:
      typeof event.title === "string" && event.title
        ? event.title
        : "Extension request",
    ...(typeof event.timeout === "number" &&
    Number.isFinite(event.timeout) &&
    event.timeout >= 0
      ? { expiresAt: Date.now() + event.timeout }
      : {}),
  };

  switch (event.method) {
    case "select":
      return {
        ...base,
        method: "select",
        options: Array.isArray(event.options)
          ? event.options.flatMap((option: unknown) =>
              typeof option === "string"
                ? [{ id: crypto.randomUUID(), value: option }]
                : [],
            )
          : [],
      };
    case "confirm":
      return {
        ...base,
        method: "confirm",
        message: typeof event.message === "string" ? event.message : "",
      };
    case "input": {
      const questions = readAskQuestions(event.title);
      if (questions)
        return { ...base, title: "Question", method: "ask", questions };
      // An unreadable question must not show its raw payload to the user.
      if (typeof event.title === "string" && event.title.startsWith(askPrefix))
        base.title =
          "ARMETIQ asked a question it could not display. Add a note or cancel.";
      return {
        ...base,
        method: "input",
        placeholder:
          typeof event.placeholder === "string" ? event.placeholder : "",
        secret: event.secret === true,
      };
    }
    case "editor":
      return {
        ...base,
        method: "editor",
        prefill: typeof event.prefill === "string" ? event.prefill : "",
      };
    default:
      return undefined;
  }
}
