import { useId, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { displayPath } from "../display-path";
import type { Workspace } from "../engine/pi-events";
import { desktopPreferences } from "../settings/desktop-preferences";

const fields = [
  [
    "copyIgnoredPaths",
    "Ignored files and folders to copy",
    ".env.local\nconfig/local",
  ],
  ["afterCreate", "After creation", "npm ci"],
  ["beforeRemove", "Before removal", "npm run cleanup"],
] as const;

function readSetup(key: string) {
  const saved = desktopPreferences.read(key);
  if (!saved)
    return { copyIgnoredPaths: "", afterCreate: "", beforeRemove: "" };
  try {
    const data: unknown = JSON.parse(saved);
    if (
      data &&
      typeof data === "object" &&
      "copyIgnoredPaths" in data &&
      Array.isArray(data.copyIgnoredPaths) &&
      data.copyIgnoredPaths.every(
        (item: unknown) => typeof item === "string",
      ) &&
      "afterCreate" in data &&
      typeof data.afterCreate === "string" &&
      "beforeRemove" in data &&
      typeof data.beforeRemove === "string"
    ) {
      return {
        copyIgnoredPaths: data.copyIgnoredPaths.join("\n"),
        afterCreate: data.afterCreate,
        beforeRemove: data.beforeRemove,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function SetupFields({ root }: { root: string }) {
  const id = useId();
  const key = `armetiq:worktree-setup:${root}`;
  const [values, setValues] = useState(() => readSetup(key));
  if (!values) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Could not read this project’s worktree settings.{" "}
        <button
          type="button"
          className="underline"
          onClick={() => {
            desktopPreferences.write(
              key,
              JSON.stringify({
                copyIgnoredPaths: [],
                afterCreate: "",
                beforeRemove: "",
              }),
            );
            setValues(readSetup(key));
          }}
        >
          Reset settings
        </button>
      </p>
    );
  }
  return fields.map(([field, label, placeholder]) => (
    <div key={field}>
      <label htmlFor={`${id}-${field}`} className="block text-sm font-medium">
        {label}
      </label>
      {field === "copyIgnoredPaths" && (
        <p className="mt-1 text-sm text-muted-foreground">
          Enter one Git-ignored path per line. Use / for subfolders. Originals
          stay in the project folder.
        </p>
      )}
      {field === "afterCreate" && (
        <p className="mt-1 text-sm text-muted-foreground">
          Enter one trusted command per line. Each runs separately in the
          worktree using Command Prompt on Windows or sh on Linux. A failure
          stops the sequence.
        </p>
      )}
      <Textarea
        id={`${id}-${field}`}
        className="mt-1.5 max-h-40 font-mono"
        spellCheck={false}
        placeholder={placeholder}
        value={values[field]}
        onChange={(event) => {
          const next = { ...values, [field]: event.target.value };
          setValues(next);
          desktopPreferences.write(
            key,
            JSON.stringify({
              ...next,
              copyIgnoredPaths: next.copyIgnoredPaths
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean),
            }),
          );
        }}
      />
    </div>
  ));
}

export function ProjectWorktreeSettings({
  workspace,
}: {
  workspace: Workspace | null;
}) {
  const [selected, setSelected] = useState("");
  const members = workspace?.stackMembers ?? [];
  const root = workspace?.stackName
    ? (members.find((member) => member.mainRoot === selected) ?? members[0])
        ?.mainRoot
    : workspace?.mainRoot;
  return (
    <div className="mt-6 space-y-4 border-t border-border pt-5">
      <div>
        <h3 id="worktree-project-setup" tabIndex={-1} className="font-semibold">
          Project setup
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {root
            ? "Applies to this project on its own and in stacks."
            : "Open a project or stack to configure worktree setup."}
        </p>
      </div>
      {members.length > 1 && (
        <Select value={root} onValueChange={setSelected}>
          <SelectTrigger aria-label="Project" className="w-full min-w-0">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {members.map((member) => (
              <SelectItem key={member.mainRoot} value={member.mainRoot}>
                {member.label} · {member.environment}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {root && (
        <>
          <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
            {displayPath(root)}
          </p>
          <SetupFields key={root} root={root} />
        </>
      )}
    </div>
  );
}
