import { FolderPlus } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ExtendingText } from "@/components/ui/extending-text";
import { Button } from "../components/ui/button";
import { InlineError } from "../components/ui/inline-error";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { displayPath } from "../display-path";
import { type Skills, useSkillSettings } from "./use-skill-settings";

export const restartNote =
  "Changes apply to new sessions. Existing sessions are unchanged.";

export function SkillRows({
  skills,
  empty,
  control,
  status,
}: {
  skills: Skills["skills"];
  empty: string;
  control: (skill: Skills["skills"][number]) => ReactNode;
  status?: (skill: Skills["skills"][number]) => string;
}) {
  const [query, setQuery] = useState("");
  const filtered = skills.filter(({ name, path }) =>
    `${name} ${path}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  if (!skills.length)
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="space-y-2">
      {skills.length > 1 && (
        <Input
          aria-label="Search skills"
          placeholder="Search skills…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {!filtered.length && (
        <p role="status" className="text-sm text-muted-foreground">
          No skills match your search.
        </p>
      )}
      {filtered.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {filtered.map((skill) => (
            <li
              key={skill.path}
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5"
            >
              <div className="min-w-0 flex-1 basis-32">
                <p className="text-sm font-medium">
                  <ExtendingText>{skill.name}</ExtendingText>
                </p>
                {skill.builtin ? (
                  <p className="truncate text-xs text-muted-foreground">
                    Built into ARMETIQ
                  </p>
                ) : (
                  <p className="font-mono text-xs text-muted-foreground">
                    <ExtendingText>{displayPath(skill.path)}</ExtendingText>
                  </p>
                )}
                {status && (
                  <p className="text-xs text-muted-foreground">
                    {status(skill)}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {control(skill)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SkillLoadError({
  skills,
}: {
  skills: ReturnType<typeof useSkillSettings>;
}) {
  if (!skills.error) return null;
  return (
    <InlineError
      message={skills.error}
      action={
        skills.data ? undefined : { label: "Try again", onClick: skills.retry }
      }
    />
  );
}

export function SkillSettings({
  restartSession,
}: {
  restartSession?: (() => void) | undefined;
}) {
  const skills = useSkillSettings();
  const { data, busy } = skills;
  return (
    <section aria-labelledby="skills-heading" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <h2 id="skills-heading" className="text-lg font-semibold">
            Skills
          </h2>
          <p className="text-sm text-muted-foreground">
            Default skills for every workspace. To change them for one
            workspace, use <strong className="font-medium">Skills</strong> in
            the sidebar.
          </p>
        </div>
        <Button
          disabled={!data || busy}
          onClick={() => void skills.update("pick")}
        >
          <FolderPlus aria-hidden="true" /> Add skill folder
        </Button>
      </div>
      <SkillLoadError skills={skills} />
      {!data ? (
        !skills.error && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading skills…
          </p>
        )
      ) : (
        <>
          <SkillRows
            skills={data.skills}
            status={({ enabled }) =>
              enabled
                ? "On by default for new sessions"
                : "Off by default for new sessions"
            }
            empty="No skills found. Add a folder that contains a SKILL.md file."
            control={({ path, name, enabled, added }) => (
              <>
                {added && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${name} from ARMETIQ`}
                    disabled={busy}
                    onClick={() =>
                      void skills.update({ action: "remove", path })
                    }
                  >
                    Remove
                  </Button>
                )}
                <Switch
                  checked={enabled}
                  aria-label={`Use ${name} by default`}
                  disabled={busy}
                  onCheckedChange={(next) =>
                    void skills.update({
                      action: "toggle",
                      path,
                      scope: null,
                      enabled: next,
                    })
                  }
                />
              </>
            )}
          />
          <p role="status" className="text-xs text-muted-foreground">
            {skills.saved ? "Saved. " : ""}
            {restartNote}
          </p>
          {skills.saved && restartSession && (
            <Button size="sm" variant="outline" onClick={restartSession}>
              Restart current session
            </Button>
          )}
          <Collapsible className="text-sm text-muted-foreground">
            <CollapsibleTrigger className="w-fit text-left cursor-pointer">
              How skills reach sessions
            </CollapsibleTrigger>
            <CollapsibleContent>
              <p className="mt-2">
                Stack workers can read only the skills selected for their own
                repository, without companion files. In standalone sessions,
                turning off an automatically discovered skill switches the
                session to this list instead of automatic project and package
                skill discovery.
              </p>
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
    </section>
  );
}
