import { Check, Star } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import type { AskDialog, DialogAnswer, PiDialog } from "../engine/pi-events";
import { errorText } from "../engine/pi-events";

type Answer = { selected: string[]; custom: string };
const answered = ({ selected, custom }: Answer) =>
  selected.length > 0 || custom.trim().length > 0;

export function AskPrompt({
  request,
  onAnswer,
}: {
  request: AskDialog;
  onAnswer: (request: PiDialog, answer: DialogAnswer) => Promise<void>;
}) {
  const root = useRef<HTMLElement>(null);
  const { questions } = request;
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Answer[]>(() =>
    questions.map(() => ({ selected: [], custom: "" })),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const question = questions[step];
  const answer = answers[step];
  const last = step === questions.length - 1;
  const canSendNow = !last && !pending && answers.some(answered);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus moves with each question
  useEffect(() => {
    if (!request.browserSignIn)
      root.current?.querySelector<HTMLElement>("[data-ask-item]")?.focus();
  }, [step, request.browserSignIn]);

  async function send(result: DialogAnswer) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await onAnswer(request, result);
    } catch (reason) {
      setError(errorText(reason, "Your answer wasn’t received. Try again."));
      setPending(false);
    }
  }

  // Unanswered questions are sent as skipped, so a long set can end early.
  function finish(next: Answer[]) {
    void send(
      next.some(answered)
        ? { value: JSON.stringify(next) }
        : { cancelled: true },
    );
  }

  function advance(next: Answer[]) {
    if (!next[step] || !answered(next[step])) return;
    if (last) finish(next);
    else setStep(step + 1);
  }

  function skip() {
    if (pending) return;
    const next = update({ selected: [], custom: "" });
    if (last) finish(next);
    else setStep(step + 1);
  }

  function update(change: Answer) {
    const next = answers.map((entry, index) =>
      index === step ? change : entry,
    );
    setAnswers(next);
    setError(null);
    return next;
  }

  function choose(label: string) {
    if (!question || !answer || pending) return;
    if (request.browserSignIn) {
      void send({
        value: JSON.stringify({
          text: "The user confirmed they signed in. The original action was not performed. Check the current page before continuing.",
        }),
      });
      return;
    }
    if (question.multiple) {
      update({
        ...answer,
        selected: answer.selected.includes(label)
          ? answer.selected.filter((item) => item !== label)
          : [...answer.selected, label],
      });
    } else advance(update({ selected: [label], custom: "" }));
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      skip();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (canSendNow) finish(answers);
    } else if (event.altKey && event.key === "ArrowLeft" && step > 0) {
      event.preventDefault();
      setStep(step - 1);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const items = [
        ...event.currentTarget.querySelectorAll<HTMLElement>("[data-ask-item]"),
      ];
      const index = items.findIndex((item) => item === event.target);
      event.preventDefault();
      const move = event.key === "ArrowDown" ? 1 : -1;
      items[(index + move + items.length) % items.length]?.focus();
    } else if (
      !(event.target instanceof HTMLInputElement) &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      /^[1-9]$/.test(event.key)
    ) {
      const option = question?.options[Number(event.key) - 1];
      if (option) {
        event.preventDefault();
        choose(option.label);
      }
    }
  }

  if (!question || !answer) return null;
  const showSubmit = question.multiple || answered(answer);
  const answeredCount = answers.filter(answered).length;
  const chip =
    "rounded-full border border-border px-2 py-0.5 text-[0.7rem] font-medium text-muted-foreground";
  return (
    // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- arrow and number keys bubble up from the native controls inside
    <section
      ref={root}
      aria-label="Question from ARMETIQ"
      aria-busy={pending}
      onKeyDown={onKeyDown}
      className="@container mb-2 max-h-[55dvh] overflow-auto rounded-xl border border-border bg-card p-4 shadow-float"
    >
      {questions.length > 1 && (
        <div className="mb-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className={`${chip} tracking-wider uppercase`}>
              Question {step + 1} of {questions.length}
            </span>
            <span className={`${chip} tabular-nums`}>
              {answeredCount} of {questions.length} answered
            </span>
          </div>
          <div
            role="progressbar"
            aria-label="Questions completed"
            aria-valuemin={0}
            aria-valuemax={questions.length}
            aria-valuenow={step}
            className="h-0.5 overflow-hidden rounded-full bg-border"
          >
            <div
              className="h-full bg-primary transition-[width] motion-reduce:transition-none"
              style={{ width: `${(step / questions.length) * 100}%` }}
            />
          </div>
        </div>
      )}
      <h2 className="text-base font-semibold whitespace-pre-wrap wrap-anywhere">
        {question.question}
      </h2>
      {question.multiple && (
        <p className="mt-0.5 text-xs text-muted-foreground">
          Choose all that apply.
        </p>
      )}
      <div
        className={`mt-3 grid gap-2 ${question.options.length > 1 ? "@lg:grid-cols-2" : ""} ${question.options.length === 3 ? "@3xl:grid-cols-3" : ""}`}
      >
        {question.options.map((option, index) => {
          const selected = answer.selected.includes(option.label);
          const recommended = question.recommended === option.label;
          return (
            <button
              key={option.label}
              type="button"
              data-ask-item=""
              aria-pressed={selected}
              disabled={pending}
              onClick={() => choose(option.label)}
              className={`relative flex w-full cursor-pointer items-start gap-2.5 overflow-hidden rounded-lg border bg-background/40 p-3 text-left transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60 aria-pressed:border-primary/70 aria-pressed:bg-primary/10 ${recommended ? "border-primary/40 before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-primary" : "border-border hover:border-input"}`}
            >
              <Kbd className="mt-px shrink-0">{index + 1}</Kbd>
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block text-sm font-medium">
                  {option.label}
                </span>
                {option.description && (
                  <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">
                    {option.description}
                  </span>
                )}
                {recommended && (
                  <span className="mt-1.5 inline-flex items-center gap-1 text-[0.7rem] font-medium text-primary">
                    <Star aria-hidden="true" className="size-3 fill-current" />
                    Recommended
                  </span>
                )}
              </span>
              {selected && (
                <Check
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-primary"
                />
              )}
            </button>
          );
        })}
      </div>
      {!request.browserSignIn && (
        <Input
          data-ask-item=""
          aria-label="Other answer"
          className="mt-2"
          placeholder="Other…"
          maxLength={4000}
          autoComplete="off"
          value={answer.custom}
          readOnly={pending}
          onChange={(event) =>
            update({
              selected: question.multiple ? answer.selected : [],
              custom: event.target.value,
            })
          }
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              advance(answers);
            }
          }}
        />
      )}
      {error && <InlineError compact className="mt-2" message={error} />}
      <span role="status" className="sr-only">
        {pending ? "Sending answer…" : ""}
      </span>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          aria-keyshortcuts="Escape"
          disabled={pending}
          onClick={skip}
        >
          {request.browserSignIn ? "Cancel" : "Skip"} <Kbd>Esc</Kbd>
        </Button>
        {canSendNow && (
          <Button
            variant="ghost"
            size="sm"
            aria-keyshortcuts="Control+Enter"
            onClick={() => finish(answers)}
          >
            Send answers <Kbd>Ctrl+Enter</Kbd>
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {step > 0 && (
            <Button
              variant="outline"
              size="sm"
              aria-keyshortcuts="Alt+ArrowLeft"
              disabled={pending}
              onClick={() => setStep(step - 1)}
            >
              Back
            </Button>
          )}
          {showSubmit && (
            <Button
              size="sm"
              disabled={pending || !answered(answer)}
              onClick={() => advance(answers)}
            >
              {pending ? "Sending…" : last ? "Send" : "Next"}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
