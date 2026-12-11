import { ChevronDown, ChevronUp, Plus, Repeat2, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { OptionSelect } from "../components/option-select";
import { Button } from "../components/ui/button";
import { Label } from "../components/ui/label";
import { RevealLabel } from "../components/ui/reveal-label";
import { Textarea } from "../components/ui/textarea";
import { firstLoopStep, type LoopPlan } from "../engine/iterative-prompt";

const loopModes = [
  { value: "manual", label: "Until stopped" },
  { value: "validated", label: "Until validated" },
];

export function loopStartHint(plan: LoopPlan) {
  if (firstLoopStep(plan)) return null;
  if (!plan.prompts.length) return "Add a prompt to start.";
  return plan.mode === "validated" && !plan.question.trim()
    ? "Fill in every prompt and the validation question to start."
    : "Fill in every prompt to start.";
}

/** Inline loop editor shown in the composer in place of the message box. */
export function IterativePromptPanel({
  plan,
  onChange,
  onStart,
  onClose,
}: {
  plan: LoopPlan;
  onChange: (plan: LoopPlan) => void;
  onStart: () => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const { mode, prompts, question } = plan;
  const hint = loopStartHint(plan);

  useEffect(() => {
    const fields = root.current?.querySelectorAll("textarea");
    const empty = [...(fields ?? [])].find((field) => !field.value.trim());
    (
      empty ?? root.current?.querySelector<HTMLElement>("[data-add-prompt]")
    )?.focus({ preventScroll: true });
  }, []);

  function move(index: number, direction: -1 | 1) {
    const destination = index + direction;
    if (destination < 0 || destination >= prompts.length) return;
    const reordered = [...prompts];
    reordered.splice(destination, 0, ...reordered.splice(index, 1));
    onChange({ ...plan, prompts: reordered });
  }

  function addPrompt() {
    const id = crypto.randomUUID();
    onChange({ ...plan, prompts: [...prompts, { id, text: "" }] });
    requestAnimationFrame(() => document.getElementById(`loop-${id}`)?.focus());
  }

  return (
    // aislop-ignore-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape and Ctrl+Enter bubble up from the native controls inside
    <section
      ref={root}
      aria-labelledby="loop-heading"
      className="max-h-[min(26rem,55dvh)] space-y-3 overflow-y-auto px-3 pt-2.5 pb-1"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          onStart();
        }
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2
            id="loop-heading"
            className="flex items-center gap-1.5 text-sm font-medium"
          >
            <Repeat2 aria-hidden="true" className="size-4" />
            Loop prompts
          </h2>
          <p className="text-xs text-muted-foreground">
            Runs these prompts in order. Each step waits for the previous reply.
          </p>
        </div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Close loop editor"
          aria-keyshortcuts="Escape"
          className="group/reveal relative hover:z-10 focus-visible:z-10"
          onClick={onClose}
        >
          <RevealLabel className="pr-9">
            Close
            <span className="font-normal text-muted-foreground">Esc</span>
          </RevealLabel>
          <X aria-hidden="true" className="relative" />
        </Button>
      </div>
      {prompts.length ? (
        <ol className="space-y-2">
          {prompts.map(({ id, text }, index) => (
            <li key={id} className="flex items-start gap-2">
              <label
                htmlFor={`loop-${id}`}
                className="mt-1.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-xs text-muted-foreground tabular-nums"
              >
                {index + 1}
                <span className="sr-only"> in prompt sequence</span>
              </label>
              <Textarea
                id={`loop-${id}`}
                className="max-h-32 min-h-9 flex-1"
                rows={1}
                placeholder={
                  index === 0
                    ? "Review the latest changes…"
                    : "What should happen next?"
                }
                value={text}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  onChange({
                    ...plan,
                    prompts: prompts.map((row) =>
                      row.id === id ? { id, text: value } : row,
                    ),
                  });
                }}
              />
              <div className="mt-0.5 flex shrink-0 items-center gap-0.5">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Move prompt ${index + 1} up`}
                  aria-disabled={index === 0}
                  className="aria-disabled:opacity-50 group/reveal relative hover:z-10 focus-visible:z-10"
                  onClick={() => move(index, -1)}
                >
                  <RevealLabel className="pr-9">Move up</RevealLabel>
                  <ChevronUp aria-hidden="true" className="relative" />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Move prompt ${index + 1} down`}
                  aria-disabled={index === prompts.length - 1}
                  className="aria-disabled:opacity-50 group/reveal relative hover:z-10 focus-visible:z-10"
                  onClick={() => move(index, 1)}
                >
                  <RevealLabel className="pr-9">Move down</RevealLabel>
                  <ChevronDown aria-hidden="true" className="relative" />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove prompt ${index + 1}`}
                  className="group/reveal relative hover:z-10 focus-visible:z-10"
                  onClick={() =>
                    onChange({
                      ...plan,
                      prompts: prompts.filter((row) => row.id !== id),
                    })
                  }
                >
                  <RevealLabel className="pr-9">Remove prompt</RevealLabel>
                  <X aria-hidden="true" className="relative" />
                </Button>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">
          No prompts yet. Add one to build the sequence.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-add-prompt=""
          onClick={addPrompt}
        >
          <Plus aria-hidden="true" /> Add prompt
        </Button>
        <div className="flex items-center gap-2">
          <Label htmlFor="loop-mode" className="text-xs text-muted-foreground">
            Repeat
          </Label>
          <OptionSelect
            id="loop-mode"
            size="sm"
            options={loopModes}
            value={mode}
            className="w-40"
            onValueChange={(value) => {
              if (value === "manual" || value === "validated")
                onChange({ ...plan, mode: value });
            }}
          />
        </div>
      </div>
      {mode === "validated" && (
        <div className="space-y-1.5">
          <Label htmlFor="loop-question">Validation question</Label>
          <Textarea
            id="loop-question"
            rows={1}
            className="max-h-32 min-h-9"
            placeholder="Do all required tests pass?"
            value={question}
            onChange={(event) =>
              onChange({ ...plan, question: event.currentTarget.value })
            }
            aria-describedby="loop-question-hint"
          />
          <p id="loop-question-hint" className="text-xs text-muted-foreground">
            Checked after each pass. Yes ends the loop; no repeats it.
          </p>
        </div>
      )}
      <p role="status" className="text-xs text-muted-foreground">
        {hint ?? "Ctrl+Enter to start. Stop the loop at any time."}
      </p>
    </section>
  );
}
