import type { Ref } from "react";
import { ExtendingText } from "@/components/ui/extending-text";
import { Input } from "../components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "../components/ui/input-group";
import { Label } from "../components/ui/label";

export function WorktreeNameFields({
  inputRef,
  stack,
  editing,
  editFolder,
  name,
  branch,
  prefix,
  branchValue,
  branchReadOnly,
  pending,
  onNameChange,
  onBranchChange,
}: {
  inputRef: Ref<HTMLInputElement>;
  stack: boolean;
  editing: boolean;
  editFolder: string | undefined;
  name: string;
  branch: string;
  prefix: string;
  branchValue: string;
  branchReadOnly: boolean;
  pending: boolean;
  onNameChange: (value: string) => void;
  onBranchChange: (value: string) => void;
}) {
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="worktree-name">
          {stack ? "Group name" : "Worktree name"}
        </Label>
        <Input
          ref={inputRef}
          id="worktree-name"
          value={name}
          maxLength={48}
          placeholder={editFolder ?? "e.g. login-fix"}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="worktree-name-help"
          readOnly={pending}
          onChange={(event) => onNameChange(event.target.value)}
        />
        <p id="worktree-name-help" className="text-sm text-muted-foreground">
          {editing
            ? "Changes the sidebar name. The folder and sessions stay in place."
            : stack
              ? "Names the group in the sidebar. Leave blank to generate a name."
              : "Names the folder. Leave blank to generate a name."}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="worktree-branch">Branch name</Label>
        <InputGroup>
          {prefix && (
            <InputGroupAddon className="max-w-[45%] font-mono text-xs">
              <ExtendingText>{prefix}</ExtendingText>
            </InputGroupAddon>
          )}
          <InputGroupInput
            id="worktree-branch"
            value={branch}
            required={editing}
            maxLength={255}
            placeholder={
              editing ? undefined : name.trim() || "Same as worktree"
            }
            autoComplete="off"
            spellCheck={false}
            aria-describedby="worktree-branch-help"
            readOnly={pending || branchReadOnly}
            onChange={(event) => onBranchChange(event.target.value)}
          />
        </InputGroup>
        <p
          id="worktree-branch-help"
          className="text-sm wrap-anywhere text-muted-foreground"
        >
          {branchReadOnly ? (
            "Switch away from this group to change its branch."
          ) : branchValue ? (
            <>
              Full branch:{" "}
              <code className="font-mono text-foreground">
                {prefix}
                {branchValue}
              </code>
            </>
          ) : editing ? (
            "Enter a branch name."
          ) : (
            "Uses the worktree name."
          )}
        </p>
      </div>
    </>
  );
}
