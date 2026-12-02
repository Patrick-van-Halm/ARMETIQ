import { ChevronRight } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { AnimatedHeight } from "../components/ui/animated-height";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { InlineError } from "../components/ui/inline-error";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { ModalToaster } from "../components/ui/toast";
import type { DialogAnswer, PiDialog } from "../engine/pi-events";
import { errorText } from "../engine/pi-events";

type Actions = {
  onAnswer: (request: PiDialog, answer: DialogAnswer) => Promise<void>;
  onExpire: (request: PiDialog) => void;
};

type Props = Actions & {
  request?: PiDialog | undefined;
  inline?: boolean;
  auth?:
    | {
        panel: ReactNode;
        browserFlow?: boolean;
        cancel: () => void;
        cancelDisabled?: boolean | undefined;
      }
    | undefined;
};

function initialFocus(root: HTMLElement | null, promptOnly: boolean) {
  const scope = promptOnly ? root?.querySelector("form") : root;
  return scope?.querySelector<HTMLElement>(
    "[data-initial-focus]:not(:disabled)",
  );
}

export function PiDialogPrompt({
  request,
  inline = false,
  auth,
  onAnswer,
  onExpire,
}: Props) {
  const root = useRef<HTMLElement>(null);
  // The form registers how Escape answers it: a cancelled answer outside sign-in.
  const onEscapeRef = useRef<(() => void) | null>(null);
  const id = useId();

  const requestId = request?.id;
  // Browser sign-in prefers the panel's Open button to the response field.
  const promptOnly = requestId !== undefined && !auth?.browserFlow;
  // Also focus when a subsequent request replaces the form in an open dialog.
  // biome-ignore lint/correctness/useExhaustiveDependencies: requests with the same focus scope still need focus on the new form
  useEffect(() => {
    initialFocus(root.current, promptOnly)?.focus();
  }, [requestId, promptOnly]);

  const content = (
    <>
      {!inline && (
        <DialogTitle
          id={`${id}-title`}
          className="mb-4 text-lg font-semibold wrap-anywhere"
        >
          {auth ? "Connect a provider" : request?.title}
        </DialogTitle>
      )}
      {auth?.panel}
      {request && (
        <PromptForm
          key={request.id}
          request={request}
          auth={auth}
          onEscapeRef={onEscapeRef}
          onAnswer={onAnswer}
          onExpire={onExpire}
        />
      )}
      {auth && !request && (
        <div className="mt-5 flex justify-end">
          <Button
            type="button"
            data-initial-focus
            variant="outline"
            disabled={auth.cancelDisabled}
            onClick={auth.cancel}
          >
            Cancel sign-in
          </Button>
        </div>
      )}
    </>
  );
  const setRoot = (node: HTMLElement | null) => {
    root.current = node;
  };
  if (inline) return <div ref={setRoot}>{content}</div>;
  return (
    <Dialog open>
      <DialogContent
        ref={setRoot}
        showCloseButton={false}
        aria-labelledby={`${id}-title`}
        aria-describedby={undefined}
        className="block max-h-[85dvh] w-[min(29rem,calc(100%-2rem))] max-w-none overflow-auto rounded-xl border border-border bg-card p-6 text-card-foreground shadow-2xl shadow-black/50 ring-0 sm:max-w-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          initialFocus(root.current, promptOnly)?.focus();
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          if (auth) auth.cancel();
          else onEscapeRef.current?.();
        }}
        // Only an answer or Cancel closes a request, as before.
        onInteractOutside={(event) => event.preventDefault()}
      >
        {auth ? <AnimatedHeight>{content}</AnimatedHeight> : content}
        <ModalToaster />
      </DialogContent>
    </Dialog>
  );
}

function PromptForm({
  request,
  auth,
  onEscapeRef,
  onAnswer,
  onExpire,
}: Actions & {
  request: PiDialog;
  auth: Props["auth"];
  onEscapeRef: RefObject<(() => void) | null>;
}) {
  const signingIn = Boolean(auth);
  const form = useRef<HTMLFormElement>(null);
  const inFlight = useRef(false);
  const id = useId();
  const [value, setValue] = useState(
    request.method === "editor" ? request.prefill : "",
  );
  const manualEntry = Boolean(auth?.browserFlow) && request.method === "input";
  const [showManual, setShowManual] = useState(false);
  const hideInput = manualEntry && !showManual;
  useEffect(() => {
    if (showManual) form.current?.querySelector("input")?.focus();
  }, [showManual]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (request.expiresAt === undefined) return;
    // Pi resolves timed requests itself. Dismiss only the expired renderer UI.
    const timer = window.setTimeout(
      () => onExpire(request),
      Math.max(0, request.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [onExpire, request]);

  async function submit(answer: DialogAnswer) {
    if (inFlight.current) return;
    if (request.expiresAt !== undefined && Date.now() >= request.expiresAt) {
      onExpire(request);
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      await onAnswer(request, answer);
    } catch (reason) {
      const fallback = "Your answer wasn’t received. Try again or cancel.";
      setError(
        request.method === "input" && request.secret
          ? fallback
          : errorText(reason, fallback),
      );
      setPending(false);
      inFlight.current = false;
    }
  }

  useEffect(() => {
    if (signingIn) return;
    onEscapeRef.current = () => void submit({ cancelled: true });
    return () => {
      onEscapeRef.current = null;
    };
  });

  const directChoice = signingIn && request.method === "select";
  const choice =
    request.method === "select" && value !== ""
      ? request.options[Number(value)]?.value
      : undefined;
  const label = manualEntry
    ? "Authorization code or redirect URL"
    : signingIn
      ? request.title
      : request.method === "select"
        ? "Option"
        : request.method === "editor"
          ? "Text"
          : "Response";
  return (
    <form
      ref={form}
      className={
        signingIn ? "animate-step-in motion-reduce:animate-none" : undefined
      }
      onSubmit={(event) => {
        event.preventDefault();
        if (
          request.method === "confirm" ||
          (request.method === "select" && choice === undefined)
        )
          return;
        if (signingIn && request.method === "input" && !value.trim()) return;
        void submit({ value: choice ?? value });
      }}
    >
      {manualEntry && (
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={showManual}
          onClick={() => setShowManual((open) => !open)}
          className="mb-2 -ml-2 text-muted-foreground"
        >
          <ChevronRight
            aria-hidden="true"
            className={`size-3.5 transition-transform motion-reduce:transition-none ${showManual ? "rotate-90" : ""}`}
          />
          Browser didn't return? Paste a code or link
        </Button>
      )}
      {request.method === "confirm" ? (
        <p className="mb-4 text-sm whitespace-pre-wrap wrap-anywhere">
          {request.message}
        </p>
      ) : directChoice || hideInput ? null : (
        <label
          className="mb-1.5 block text-sm font-medium whitespace-pre-wrap wrap-anywhere"
          htmlFor={`${id}-value`}
        >
          {label}
        </label>
      )}
      {request.method === "select" &&
        (directChoice ? (
          <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-medium text-foreground">
              {request.title}
            </legend>
            <div className="grid max-h-[min(22rem,45dvh)] gap-1 overflow-y-auto p-1">
              {request.options.map((option, index) => (
                <Button
                  key={option.id}
                  type="button"
                  variant="outline"
                  className="h-auto justify-start py-2 text-left whitespace-normal wrap-anywhere"
                  data-initial-focus={index === 0 ? "" : undefined}
                  disabled={pending || auth?.cancelDisabled}
                  onClick={() => void submit({ value: option.value })}
                >
                  {option.value}
                </Button>
              ))}
            </div>
          </fieldset>
        ) : (
          <Select
            value={value}
            disabled={pending || !request.options.length}
            onValueChange={setValue}
          >
            <SelectTrigger
              data-initial-focus
              id={`${id}-value`}
              className="w-full"
            >
              <SelectValue
                placeholder={
                  request.options.length
                    ? "Choose an option"
                    : "No options provided"
                }
              />
            </SelectTrigger>
            <SelectContent>
              {request.options.map((option, index) => (
                <SelectItem key={option.id} value={String(index)}>
                  {option.value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ))}
      {request.method === "input" && !hideInput && (
        <Input
          data-initial-focus
          id={`${id}-value`}
          type={request.secret ? "password" : "text"}
          autoComplete={request.secret ? "off" : undefined}
          value={value}
          placeholder={request.placeholder}
          readOnly={pending}
          onChange={(event) => setValue(event.target.value)}
        />
      )}
      {request.method === "editor" && (
        <Textarea
          data-initial-focus
          id={`${id}-value`}
          rows={6}
          value={value}
          readOnly={pending}
          onChange={(event) => setValue(event.target.value)}
        />
      )}
      {error && <InlineError className="mt-3" message={error} />}
      {pending && (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          {signingIn ? "Continuing sign-in…" : "Sending answer…"}
        </p>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        {auth && (
          <Button
            type="button"
            variant="outline"
            disabled={auth.cancelDisabled}
            onClick={auth.cancel}
          >
            Cancel sign-in
          </Button>
        )}
        {request.method === "confirm" ? (
          <>
            <Button
              data-initial-focus
              variant="outline"
              disabled={pending}
              onClick={() => void submit({ confirmed: false })}
            >
              No
            </Button>
            <Button
              disabled={pending}
              onClick={() => void submit({ confirmed: true })}
            >
              Yes
            </Button>
          </>
        ) : (
          <>
            {!signingIn && (
              <Button
                data-initial-focus={
                  request.method === "select" && !request.options.length
                    ? ""
                    : undefined
                }
                variant="outline"
                disabled={pending}
                onClick={() => void submit({ cancelled: true })}
              >
                Cancel
              </Button>
            )}
            {!directChoice && !hideInput && (
              <Button
                type="submit"
                disabled={
                  pending ||
                  auth?.cancelDisabled ||
                  (request.method === "select" && choice === undefined) ||
                  (signingIn && request.method === "input" && !value.trim())
                }
              >
                {manualEntry ? "Continue" : signingIn ? "Sign in" : "Submit"}
              </Button>
            )}
          </>
        )}
      </div>
    </form>
  );
}
