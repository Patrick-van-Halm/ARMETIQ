import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import type { StackWorktreeMember } from "./pi-worktrees";

export type MemberChoice = StackWorktreeMember & {
  repository: string;
  included: boolean;
};

export function StackWorktreeMembers({
  choices,
  pending,
  onChange,
}: {
  choices: MemberChoice[];
  pending: boolean;
  onChange: (choice: MemberChoice) => void;
}) {
  const count = choices.filter(({ included }) => included).length;
  return (
    <details className="rounded-md border border-border px-3 py-2">
      <summary className="cursor-pointer rounded-sm text-sm font-medium">
        Repositories and bases ({count} of {choices.length})
      </summary>
      <p className="mt-2 text-sm text-muted-foreground">
        Choose which repositories get a worktree. Leave a base blank to start at
        that repository’s current commit, or enter a branch, tag, or commit.
      </p>
      <fieldset className="mt-2 divide-y divide-border" disabled={pending}>
        <legend className="sr-only">Repositories and bases</legend>
        {choices.map((choice) => (
          <div className="space-y-2 py-2" key={choice.index}>
            <Label className="items-start font-normal">
              <Checkbox
                className="mt-0.5 shrink-0"
                checked={choice.included}
                onCheckedChange={(checked) =>
                  onChange({ ...choice, included: checked === true })
                }
              />
              <span className="min-w-0 wrap-anywhere">{choice.repository}</span>
            </Label>
            {choice.included && (
              <Input
                aria-label={`Base for ${choice.repository}`}
                value={choice.base}
                maxLength={255}
                placeholder="Current commit"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) =>
                  onChange({ ...choice, base: event.target.value })
                }
              />
            )}
          </div>
        ))}
      </fieldset>
    </details>
  );
}
