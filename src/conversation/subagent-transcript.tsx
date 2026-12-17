import { cn } from "cn";
import type {
  SubagentEntry,
  SubagentRun,
  ToolActivity,
} from "../engine/pi-events";
import { flowTranscript } from "./agent-flow-view";
import { Markdown } from "./lazy-markdown";
import { SubagentGroup } from "./subagent-group";
import { ToolGroup } from "./tool-calls";

type Exchange = {
  kind: "exchange";
  asker: string;
  question: string;
  answerer: string;
  answer?: string;
};
type Part =
  | { kind: "text"; role: string; text: string }
  | { kind: "tools"; items: ToolActivity[] }
  | { kind: "subagents"; items: ToolActivity[] }
  | Exchange;
/** A call still waiting for its result. */
type Open = { id: string | undefined; settle: (entry: SubagentEntry) => void };

function readArgs(json: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : undefined;
  } catch {
    return undefined;
  }
}

function askedQuestions(args: Record<string, unknown> | undefined) {
  const questions = args?.questions;
  if (!Array.isArray(questions)) return "";
  return questions
    .map((item: unknown) =>
      item && typeof item === "object" && "question" in item
        ? item.question
        : undefined,
    )
    .filter((question): question is string => typeof question === "string")
    .join("\n\n");
}

/** Pairs tool calls with their results and questions with their answers. */
function toParts(transcript: SubagentEntry[], running: boolean): Part[] {
  const parts: Part[] = [];
  const open: Open[] = [];
  const calls = new Map<string, ToolActivity>();
  let asking: Exchange | undefined;
  const settle = (entry: SubagentEntry) => {
    // Older transcripts have no IDs, so their results pair in order.
    const found = open.findIndex(({ id }) => id === entry.id);
    const index = found < 0 && !entry.id ? 0 : found;
    if (index < 0) return false;
    const match = open.splice(index, 1)[0];
    match?.settle(entry);
    return Boolean(match);
  };
  transcript.forEach((entry, index) => {
    const { role, text, id, nested, subagent } = entry;
    if (role === "tool") {
      const space = text.indexOf(" ");
      const name = space < 0 ? text : text.slice(0, space);
      const args = space < 0 ? undefined : readArgs(text.slice(space + 1));
      if (name === "ask" && !nested) {
        const exchange: Exchange = {
          kind: "exchange",
          asker: "Asked you",
          question: askedQuestions(args) || text,
          answerer: "You",
        };
        parts.push(exchange);
        open.push({
          id,
          settle: ({ text: answer }) => {
            exchange.answer = answer;
          },
        });
        return;
      }
      const status = nested?.status ?? "Running";
      const call: ToolActivity = {
        kind: "tool",
        id: id ?? `call-${index}`,
        name,
        args,
        output: nested?.output,
        status: !running && status === "Running" ? "Interrupted" : status,
        startedAt: nested?.startedAt,
        durationMs: nested?.durationMs,
        ...(subagent && { subagent }),
      };
      if (nested) {
        const parent = calls.get(nested.parentId);
        if (!parent) return;
        parent.children ??= [];
        parent.children.push(call);
      }
      if (id) calls.set(id, call);
      if (nested) return;
      // A stack lead's subagents show apart from its tool calls, as in the main conversation.
      const kind = name === "subagent" ? "subagents" : "tools";
      const last = parts.at(-1);
      if (last?.kind === kind) last.items.push(call);
      else parts.push({ kind, items: [call] });
      open.push({
        id,
        settle: (result) => {
          call.output = result.text;
          call.status = result.role === "error" ? "Failed" : "Finished";
        },
      });
    } else if (role === "result" || role === "user" || role === "error") {
      if (!settle(entry)) parts.push({ kind: "text", role, text });
    } else if (role === "question") {
      asking = {
        kind: "exchange",
        asker: "Asked the orchestrator",
        question: text,
        answerer: "Orchestrator",
      };
      parts.push(asking);
    } else if (role === "orchestrator" && asking) {
      asking.answer = text;
      asking = undefined;
    } else parts.push({ kind: "text", role, text });
  });
  return parts;
}

function ExchangeView({ part, running }: { part: Exchange; running: boolean }) {
  return (
    <div className="ml-1 space-y-1.5 border-l-2 border-primary/40 py-0.5 pl-3">
      <div>
        <p className="font-medium text-primary">{part.asker}</p>
        <Markdown text={part.question} className="leading-5" />
      </div>
      <div>
        <p className="font-medium text-muted-foreground">{part.answerer}</p>
        {part.answer ? (
          <Markdown text={part.answer} className="leading-5" />
        ) : (
          <p className="text-muted-foreground">
            {running ? "Waiting for an answer…" : "No answer."}
          </p>
        )}
      </div>
    </div>
  );
}

export function SubagentTranscript({
  run,
  running,
  scroll = true,
}: {
  run: SubagentRun;
  running: boolean;
  /** Off when a scrolling parent already bounds the height. */
  scroll?: boolean;
}) {
  const parts = toParts(flowTranscript(run), running);
  return (
    <ol
      aria-label="Subagent transcript"
      className={cn(
        "space-y-3 border-l border-border pl-3",
        scroll && "max-h-[70vh] overflow-auto",
      )}
    >
      {parts.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: entries are append-only and have no ID
        <li key={index} className="min-w-0">
          {part.kind === "tools" ? (
            <ToolGroup items={part.items} />
          ) : part.kind === "subagents" ? (
            <SubagentGroup items={part.items} nested />
          ) : part.kind === "exchange" ? (
            <ExchangeView part={part} running={running} />
          ) : (
            <>
              <p
                className={`font-medium ${part.role === "error" ? "text-destructive" : "text-muted-foreground"}`}
              >
                {part.role === "orchestrator"
                  ? "Orchestrator"
                  : part.role === "error"
                    ? "Error"
                    : part.role === "user"
                      ? "You"
                      : run.model}
              </p>
              {part.role === "error" ? (
                <p className="whitespace-pre-wrap wrap-anywhere text-destructive">
                  {part.text}
                </p>
              ) : (
                <Markdown text={part.text} className="leading-5" />
              )}
            </>
          )}
        </li>
      ))}
    </ol>
  );
}
