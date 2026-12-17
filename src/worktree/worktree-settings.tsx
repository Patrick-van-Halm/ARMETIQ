import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { InlineError } from "../components/ui/inline-error";
import type { Workspace } from "../engine/pi-events";
import { desktopPreferences } from "../settings/desktop-preferences";

import { ProjectWorktreeSettings } from "./project-worktree-settings";

const defaultPrefix = "armetiq/";
const prefixKey = "armetiq:worktree-branch-prefix";
const labelsKey = "armetiq:worktree-names";

function prefixError(prefix: string) {
  if (!prefix) return null;
  return prefix.length > 64 ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(prefix) ||
    /\.\.|\/\/|\/\.|\.lock\//.test(prefix)
    ? "Use up to 64 letters, numbers, dashes, underscores, dots, or slashes. Start with a letter or number."
    : null;
}

export function branchPrefix() {
  const prefix = desktopPreferences.read(prefixKey) ?? defaultPrefix;
  return prefixError(prefix) ? defaultPrefix : prefix;
}

function worktreeLabels(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(
      desktopPreferences.read(labelsKey) ?? "{}",
    );
    if (typeof value !== "object" || !value || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

export function worktreeLabel(root: string, folder: string) {
  return worktreeLabels()[root] ?? folder;
}

export function saveWorktreeLabel(root: string, label: string, folder: string) {
  const { [root]: _previous, ...labels } = worktreeLabels();
  const name = label.trim();
  desktopPreferences.write(
    labelsKey,
    JSON.stringify(
      name && name !== folder ? { ...labels, [root]: name } : labels,
    ),
  );
}

export function WorktreeSettings({
  workspace,
}: {
  workspace: Workspace | null;
}) {
  const id = useId();
  const [value, setValue] = useState(branchPrefix);
  const error = prefixError(value);

  function change(next: string) {
    setValue(next);
    if (prefixError(next)) return;
    desktopPreferences.write(prefixKey, next);
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="max-w-md">
      <h2 id={`${id}-heading`} className="text-lg font-semibold">
        Worktrees
      </h2>
      <label htmlFor={id} className="mt-5 block text-sm font-medium">
        Branch prefix
      </label>
      <Input
        id={id}
        value={value}
        placeholder="e.g. your-name/"
        autoComplete="off"
        spellCheck={false}
        maxLength={80}
        aria-invalid={Boolean(error)}
        aria-describedby={`${id}-help`}
        className="mt-1.5 font-mono"
        onChange={(event) => change(event.target.value)}
      />
      <p id={`${id}-help`} className="mt-2 text-sm text-muted-foreground">
        Added in front of every worktree branch. For example:{" "}
        <code className="font-mono text-foreground wrap-anywhere">
          {error ? branchPrefix() : value}login-fix
        </code>
      </p>
      {error && <InlineError className="mt-3" message={error} />}
      <ProjectWorktreeSettings workspace={workspace} />
    </section>
  );
}
