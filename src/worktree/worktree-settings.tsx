import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { InlineError } from "../components/ui/inline-error";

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
  try {
    const prefix = localStorage.getItem(prefixKey) ?? defaultPrefix;
    return prefixError(prefix) ? defaultPrefix : prefix;
  } catch {
    return defaultPrefix;
  }
}

function worktreeLabels(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(labelsKey) ?? "{}");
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
  try {
    localStorage.setItem(
      labelsKey,
      JSON.stringify(
        name && name !== folder ? { ...labels, [root]: name } : labels,
      ),
    );
  } catch {
    // A display name is a convenience; the worktree itself is already saved.
  }
}

export function WorktreeSettings() {
  const id = useId();
  const [value, setValue] = useState(branchPrefix);
  const error = prefixError(value);

  function change(next: string) {
    setValue(next);
    if (prefixError(next)) return;
    try {
      localStorage.setItem(prefixKey, next);
    } catch {
      // The field keeps the value for this session if storage is unavailable.
    }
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
    </section>
  );
}
