import { MessageSquareText } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { OptionSelect } from "@/components/option-select";
import { ExtendingText } from "../components/ui/extending-text";
import type { ChatImage } from "../engine/chat-image";
import { canChangeSession } from "../engine/pi-workspace-state";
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
  /** A screenshot for the current marks is still being prepared. */
  imagePending?: boolean;
  /** How to select, shown while nothing is selected. */
  hint: string;
};

const NEW_SESSION = "new";

export function formatDiscussContext(
  draft: string,
  { source, items }: Pick<DiscussContext, "source" | "items">,
) {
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
  const [pending, setPending] = useState(true);
  const [newProcess, setNewProcess] = useState<string>();
  const latest = useRef(pi);
  const origin = useRef(pi.state.session?.id);
  const destination = useRef<Promise<string | undefined>>(null);
  const managedProcess = useRef<string>(undefined);
  const sent = useRef(false);
  useEffect(() => {
    latest.current = pi;
  });
  const choose = useCallback((choice: string) => {
    const { newSession, startSession } = latest.current;
    setPending(true);
    const request =
      choice === NEW_SESSION ? newSession() : startSession(choice);
    destination.current = request;
    void request.then((processId) => {
      if (processId) managedProcess.current = processId;
      if (destination.current !== request) return;
      if (processId && choice === NEW_SESSION) setNewProcess(processId);
      setPending(false);
    });
  }, []);
  useEffect(() => {
    // aislop-ignore-next-line react/set-state-in-effect -- starts the pane's session once on mount
    choose(NEW_SESSION);
    return () => {
      const request = destination.current;
      destination.current = null;
      // aislop-ignore-next-line react-hooks/exhaustive-deps -- the latest request and origin are wanted at close time
      const back = origin.current;
      if (sent.current || !back || !request) return;
      void request.then(() => {
        const { readState, startSession } = latest.current;
        const active = readState().session;
        if (
          active &&
          active.processId === managedProcess.current &&
          active.id !== back
        )
          void startSession(back);
      });
    };
  }, [choose]);

  const active = pi.state.session;
  const choice =
    active && active.processId === newProcess
      ? NEW_SESSION
      : (active?.id ?? "");
  const options = sessionOptions(pi);
  if (choice && !options.some(({ value }) => value === choice))
    options.push({ value: choice, label: "Current session" });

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
          className="h-7 w-auto max-w-64 text-xs"
          value={choice}
          options={options}
          disabled={pending || !canChangeSession(pi.state)}
          onValueChange={choose}
        />
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
          <MessageSquareText aria-hidden="true" className="size-3.5 shrink-0" />
          <ExtendingText>{summary}</ExtendingText>
        </p>
      </div>
      <ConversationComposer
        pi={pi}
        needsProvider={needsProvider}
        emptyConversation={false}
        connectButton={connectButton}
        attach={{
          text: (draft) => formatDiscussContext(draft, context),
          images: context.images,
          imagePending: context.imagePending === true,
          blocked: pending,
          onSent: () => {
            sent.current = true;
            onSent();
          },
        }}
      />
    </div>
  );
}
