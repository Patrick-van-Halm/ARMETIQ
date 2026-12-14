import { FileText, Folder } from "lucide-react";
import type { ComponentType } from "react";
import { ExtendingText } from "../components/ui/extending-text";
import { HoverCard } from "../components/ui/hover-card";
import type { segmentsOf } from "./mention-editor";
import type { Choice } from "./mention-lookup";
import type { ReferenceWarning } from "./reference-stamp-status";

type Reference = Exclude<ReturnType<typeof segmentsOf>[number], string>;

const PILL_CLASS =
  "ml-auto inline-flex h-5 max-w-[45%] shrink-0 items-center gap-1 rounded-md border border-border bg-muted px-1.5 text-xs leading-none text-foreground";

/** The suggestion list shown above the composer while typing @, / or #. */
export function MentionMenu({
  listId,
  heading,
  choices,
  activeIndex,
  paths,
  pathError,
  status,
  Icon,
  onPick,
}: {
  listId: string;
  heading: string;
  choices: Choice[];
  activeIndex: number;
  paths: boolean;
  pathError: string | undefined;
  status: string;
  Icon: ComponentType<{
    "aria-hidden"?: "true";
    size?: number;
    className?: string;
  }>;
  onPick: (choice: Choice) => void;
}) {
  return (
    <div className="absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg">
      <p className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
        {heading}
        {choices.length > 0 && (
          <span className="hidden font-normal sm:inline">
            ↑↓ Navigate · Enter or Tab to insert
          </span>
        )}
      </p>
      {choices.length > 0 && paths && pathError && (
        <p
          role="status"
          className="break-words px-3 py-2 text-xs text-muted-foreground"
        >
          {pathError}
        </p>
      )}
      {choices.length > 0 ? (
        <div
          id={listId}
          role="listbox"
          aria-label={heading}
          className="max-h-[min(14rem,35vh)] overflow-y-auto p-1"
        >
          {choices.map((choice, index) => {
            const ChoiceIcon = paths
              ? choice.label.endsWith("/")
                ? Folder
                : FileText
              : Icon;
            return (
              <button
                key={choice.value}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                type="button"
                tabIndex={-1}
                className="flex w-full min-w-0 items-start gap-2 overflow-hidden rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent aria-selected:bg-accent aria-selected:text-accent-foreground"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPick(choice)}
              >
                <ChoiceIcon
                  aria-hidden="true"
                  size={15}
                  className="mt-0.5 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0">
                  <ExtendingText className="font-medium">
                    {choice.label}
                  </ExtendingText>
                  {choice.detail && (
                    <ExtendingText className="text-xs text-muted-foreground">
                      {choice.detail}
                    </ExtendingText>
                  )}
                </span>
                {choice.pill && (
                  <HoverCard content={choice.pill.title} side="top" align="end">
                    <span className={PILL_CLASS}>
                      <Folder
                        aria-hidden="true"
                        size={12}
                        className="shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">{choice.pill.label}</span>
                    </span>
                  </HoverCard>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
          {status}
        </p>
      )}
    </div>
  );
}

/** Collapsed list of what the draft references, with a count of items to review. */
export function ReferenceSummary({
  references,
  missing,
  fileWarnings,
}: {
  references: Reference[];
  missing: string[];
  fileWarnings: ReadonlyMap<string, ReferenceWarning>;
}) {
  if (!references.length && !missing.length) return null;
  return (
    <details className="mx-3 pt-1 text-xs text-muted-foreground">
      <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
        References
        {references.length > 0 ? ` (${references.length})` : ""}
        {(missing.length > 0 || fileWarnings.size > 0) && (
          <span className="ml-1 text-warning" role="status">
            · {missing.length + fileWarnings.size} to review
          </span>
        )}
      </summary>
      <ul className="max-h-28 list-inside list-disc overflow-auto py-1">
        {[
          ...new Map(
            references.map((reference) => [reference.token, reference]),
          ).values(),
        ].map((reference) => (
          <li key={reference.token} className="break-all">
            {reference.title}
            {reference.kind === "file" &&
              fileWarnings.get(reference.target) && (
                <span className="ml-1 text-warning">
                  ·{" "}
                  {fileWarnings.get(reference.target) === "changed"
                    ? "Changed since attaching"
                    : "Missing or unavailable"}
                </span>
              )}
          </li>
        ))}
        {missing.map((token) => (
          <li key={token} className="break-all text-warning">
            No longer available: {token}
          </li>
        ))}
      </ul>
    </details>
  );
}
