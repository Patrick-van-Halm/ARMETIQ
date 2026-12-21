import { type ChatImage, IMAGE_ONLY_PROMPT } from "./chat-image";
import { splitSuggestions } from "./follow-up-suggestions";

export type StackMember = {
  label: string;
  root: string;
  mainRoot: string;
  path: string;
  environment: string;
};

export type Workspace = {
  selectedPath: string;
  root: string;
  mainRoot: string;
  branch: string | null;
  initialized: boolean;
  linked: boolean;
  stackName?: string;
  stackRepos?: string[];
  stackMembers?: StackMember[];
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
  suggestions?: string[];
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
  /** What a `subagent` call did; older sessions ran the whole worker inside the call. */
  delegation?: "started" | "answered" | "followed-up";
  checkExit?: number;
  stackRepo?: string;
  replayedTaskId?: string;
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
  /** Set for a stack's repository worker, which is named by its repo. */
  repo?: string;
  /** The configured agent case that ran this worker, if any. */
  caseName?: string;
  /** Set for a configured agent flow case, which is named by its role. */
  flow?: FlowStage;
  transcript: SubagentEntry[];
  suggestions?: string[];
};
/** Where a worker sits in an agent flow handoff. `handoff` marks the run's last report. */
export type FlowStage = {
  runId: string;
  /** Original assignment, absent on saved stage-based flows. */
  agent?: string;
  stage: number;
  stages: number;
  name: string;
  /** The case's provider ID, which tells apart the same model on two providers. */
  provider?: string;
  /** While the case waits for its provider quota to reset, the reset time in epoch ms. */
  waitUntil?: number;
  /** The original model's display name after a quota fallback switched models. */
  fallbackFrom?: string;
  /** Case names a validator reviews. */
  validates?: string[];
  handoff?: "finished" | "interrupted";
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
  /** The run a stack lead's subagent call started. */
  subagent?: SubagentRun;
};
export type SubagentStatus =
  | "Queued"
  | "Awaiting report"
  | "Interrupted"
  | "Timed out"
  | "Running"
  | "Waiting"
  | "Finished"
  | "Failed"
  | "Stopped";
/** A worker's finish, question or stop, delivered to the orchestrator after its call returned. */
export type SubagentReport = {
  kind: "subagent-report";
  id: string;
  status: Exclude<
    SubagentStatus,
    "Queued" | "Running" | "Awaiting report" | "Interrupted"
  >;
  text: string;
  durationMs: number | undefined;
  run: SubagentRun;
  sentAt: number | undefined;
};
/** A worker's latest state, for the status panel above the composer. */
export type LiveSubagent = SubagentRun & {
  status: SubagentStatus;
  task: string;
  startedAt: number | undefined;
  lastProgressAt?: number | undefined;
  result?: string | undefined;
  /** Canonical stack member selector when available (labels can repeat). */
  repoAddress?: string | undefined;
  callId?: string | undefined;
  /** A terminal report or tool result reached the coordinator. */
  reported?: boolean | undefined;
  pullRequests?: { url: string; created: boolean }[] | undefined;
};
/** Marks where Pi compacted earlier context. */
export type CompactionMarker = {
  kind: "compaction";
  id: string;
  tokensBefore: number | null;
};
export type TimelineItem =
  | ChatMessage
  | ToolActivity
  | CompactionMarker
  | SubagentReport;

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
  browserWaiting?: boolean;
  title: string;
  expiresAt?: number;
} & (
  | { method: "select"; options: { id: string; value: string }[] }
  | { method: "confirm"; message: string }
  | { method: "input"; placeholder: string; secret: boolean }
  | { method: "editor"; prefill: string }
  | { method: "ask"; questions: AskQuestion[]; browserSignIn?: boolean }
);
export type AskDialog = Extract<PiDialog, { method: "ask" }>;
type AskQuestion = {
  question: string;
  multiple: boolean;
  recommended: string | null;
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
      const { recommended } = item;
      return options.length
        ? [
            {
              question: item.question,
              multiple: item.multiple === true,
              recommended:
                typeof recommended === "string" &&
                recommended &&
                options.some(({ label }) => label === recommended)
                  ? recommended
                  : null,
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
      ? images.length && text.trim() === IMAGE_ONLY_PROMPT
        ? ""
        : text.replace(
            /\n\n<armetiq_session_mentions>[\s\S]*<\/armetiq_session_mentions>$/,
            "",
          )
      : text;
  const visibleText = shownText || (role === "assistant" ? streamedText : "");
  if (!visibleText && !images.length) return undefined;
  const reply = role === "assistant" ? splitSuggestions(visibleText) : null;
  const sentAt = readTimestamp(message.timestamp);
  return {
    ...chatMessage(
      role,
      reply?.text ?? visibleText,
      role === "assistant" ? readAssistantAuthor(message, fallback) : null,
    ),
    ...(reply?.suggestions.length &&
      (message.stopReason === "stop" || message.stopReason === "toolUse") && {
        suggestions: reply.suggestions,
      }),
    ...(images.length > 0 && { images }),
    ...(sentAt !== undefined && { sentAt }),
    tokens: estimateTokens(visibleText),
    ...(role === "assistant" &&
      message.stopReason === "toolUse" && { progress: true }),
  };
}

export function checkOutcome(result: unknown) {
  const exit = record(record(result)?.details)?.exit_code;
  return typeof exit === "number" ? { checkExit: exit } : {};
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

export function readDuration(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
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
        title: base.title.replace("armetiq-code-trust:", ""),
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
