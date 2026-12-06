import { MessageSquareText } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { OptionSelect } from "@/components/option-select";
import type { ChatImage } from "../engine/chat-image";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import type { GraphContextItem } from "../workspace/code-graph/graph-context";
import { ConversationComposer } from "./conversation-composer";

type Pi = ReturnType<typeof usePiWorkspace>;

/** What a pane adds to the message: the selected parts and any annotated images. */
export type DiscussContext = {
  /** Where the selection was made, such as "Code Graph". */
  source: string;
  items: GraphContextItem[];
  images: ChatImage[];
  /** How to select, shown while nothing is selected. */
  hint: string;
};

const NEW_SESSION = "new";

function withContext(draft: string, { source, items }: DiscussContext) {
  if (!items.length) return draft;
  const list = items
    .map(
      ({ label, detail }, index) =>
        `${index + 1}. ${label}${detail ? `\n${detail.replace(/^/gm, "   ")}` : ""}`,
    )
    .join("\n");
  return `${draft.trim()}\n\n---\nSelected in ${source}:\n${list}`;
}

/** Recent sessions in the open checkout, newest first. */
function sessionOptions({ state }: Pi) {
  const sessions =
    state.checkouts.find(({ root }) => root === state.workspace?.root)
      ?.sessions ?? [];
  return [
    { value: NEW_SESSION, label: "New session" },
    ...sessions
      .filter(({ archived, empty }) => !archived && !empty)
      .sort(
        (a, b) =>
          (b.lastUserMessageAt ?? b.updatedAt) -
          (a.lastUserMessageAt ?? a.updatedAt),
      )
      .slice(0, 30)
      .map(({ id, title }) => ({
        value: id,
        label: title.trim() || "Untitled session",
        group: "Recent sessions",
      })),
  ];
}

/**
 * The full composer under a pane, sending the pane's selection to a chosen session.
 * Choosing a session makes it active; closing the pane without sending switches back.
 */
export function DiscussComposer({
  pi,
  needsProvider,
  connectButton,
  context,
  onSent,
}: {
  pi: Pi;
  needsProvider: boolean;
  connectButton: ReactNode;
  context: DiscussContext;
  onSent: () => void;
}) {
  const [choice, setChoice] = useState(NEW_SESSION);
  const latest = useRef(pi);
  const origin = useRef(pi.state.session?.id);
  const sent = useRef(false);
  useEffect(() => {
    latest.current = pi;
  });
  useEffect(() => {
    const { state, newSession, startSession } = latest.current;
    if (choice === NEW_SESSION) void newSession();
    else if (state.session?.id !== choice) void startSession(choice);
  }, [choice]);
  useEffect(
    () => () => {
      const { state, startSession } = latest.current;
      const back = origin.current;
      if (!sent.current && back && state.session?.id !== back)
        void startSession(back);
    },
    [],
  );

  const { items } = context;
  const summary = items.length
    ? `${items.length} selected: ${items.map(({ label }) => label).join(", ")}`
    : context.hint;
  return (
    <div className="shrink-0 border-t border-border">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3 sm:px-6">
        <OptionSelect
          size="sm"
          label="Send to session"
          title="Send to session"
          className="h-7 w-auto max-w-64 text-xs"
          value={choice}
          options={sessionOptions(pi)}
          onValueChange={setChoice}
        />
        <p
          className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground"
          title={summary}
        >
          <MessageSquareText aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{summary}</span>
        </p>
      </div>
      <ConversationComposer
        pi={pi}
        needsProvider={needsProvider}
        emptyConversation={false}
        connectButton={connectButton}
        attach={{
          text: (draft) => withContext(draft, context),
          images: context.images,
          onSent: () => {
            sent.current = true;
            onSent();
          },
        }}
      />
    </div>
  );
}
