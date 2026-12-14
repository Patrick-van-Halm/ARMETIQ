import { useId, useState } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { displayPath } from "../display-path";
import type { IssueLink } from "./issue-tracker";
import {
  type IssueValidation,
  type ValidationSession,
  validationFreshness,
  validationVerdicts,
} from "./issue-validation";
import type { TodoScope } from "./todo-capture";

type EvidenceProps = {
  issue: IssueLink;
  checkout: (TodoScope & { branch: string | null }) | undefined;
  session: ValidationSession | undefined;
  result: IssueValidation | undefined;
  canLaunch: boolean;
  onOpen: (session: ValidationSession) => void;
  onRecord: (result: IssueValidation) => void;
};

export function IssueValidationDetails({
  issue,
  checkout,
  session,
  result,
  canLaunch,
  onOpen,
  onRecord,
}: EvidenceProps) {
  const [recording, setRecording] = useState(false);
  const recordedSession = result?.session;
  if (!result && !session) return null;
  return (
    <div className="space-y-0.5 pb-1 pl-6 text-xs text-muted-foreground">
      {
        <details>
          <summary className="w-fit cursor-pointer rounded-sm py-1 text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            {result ? `Validated: ${result.verdict}` : "Validation"}
          </summary>
          <p>Last synced: {new Date(issue.checkedAt).toLocaleString()}</p>
          {result && checkout && (
            <p>{validationFreshness(result, issue, checkout)}</p>
          )}
          {result && recordedSession && (
            <div className="space-y-1 break-words">
              <p>Recorded {new Date(result.recordedAt).toLocaleString()}</p>
              <p>Checkout: {displayPath(recordedSession.checkout)}</p>
              <p>Local ref: {result.localRef || "Not recorded"}</p>
              <p>Upstream ref: {result.upstreamRef || "Not recorded"}</p>
              <p className="whitespace-pre-wrap">{result.evidence}</p>
              <Button
                size="xs"
                variant="outline"
                disabled={!canLaunch}
                onClick={() => onOpen(recordedSession)}
              >
                Open evidence session
              </Button>
            </div>
          )}
          {session && (
            <div className="mt-1 flex flex-wrap gap-1">
              {recordedSession?.sessionId !== session.sessionId && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canLaunch}
                  onClick={() => onOpen(session)}
                >
                  Open validation session
                </Button>
              )}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setRecording((open) => !open)}
              >
                {recording ? "Cancel recording" : "Record result"}
              </Button>
            </div>
          )}
          {recording && session && (
            <ValidationForm
              key={session.sessionId}
              session={session}
              onSave={(next) => {
                onRecord(next);
                setRecording(false);
              }}
            />
          )}
        </details>
      }
    </div>
  );
}

function ValidationForm({
  session,
  onSave,
}: {
  session: ValidationSession;
  onSave: (result: IssueValidation) => void;
}) {
  const [verdictChoice, setVerdictChoice] = useState("");
  const refsRequired = verdictChoice !== "Incomplete evidence";
  const formId = useId();
  return (
    <form
      className="mt-1 grid gap-2 rounded-lg border border-border bg-card p-4 text-foreground"
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const field = (name: string) => String(fields.get(name) ?? "").trim();
        const verdict = validationVerdicts.find(
          (label) => label === field("verdict"),
        );
        const localRef = field("localRef");
        const upstreamRef = field("upstreamRef");
        const evidence = field("evidence");
        if (
          !verdict ||
          !evidence ||
          (verdict !== "Incomplete evidence" && (!localRef || !upstreamRef))
        )
          return;
        onSave({
          session,
          verdict,
          localRef,
          upstreamRef,
          evidence,
          recordedAt: new Date().toISOString(),
        });
      }}
    >
      <p className="text-muted-foreground">
        From the linked session, enter the verdict, refs tested and a short
        evidence note. This only records a local result.
      </p>
      <p className="break-words text-muted-foreground">
        Checkout: {displayPath(session.checkout)}
      </p>
      <label className="grid min-w-0 gap-1">
        Verdict
        <select
          name="verdict"
          required
          value={verdictChoice}
          onChange={(event) => setVerdictChoice(event.target.value)}
          className="h-8 min-w-0 rounded-md border border-input bg-background px-2 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <option value="" disabled>
            Choose a verdict
          </option>
          {validationVerdicts.map((verdict) => (
            <option key={verdict}>{verdict}</option>
          ))}
        </select>
      </label>
      <label htmlFor={`${formId}-local`} className="grid min-w-0 gap-1">
        Local ref
        <Input
          id={`${formId}-local`}
          name="localRef"
          required={refsRequired}
          placeholder="Branch and commit"
        />
      </label>
      <label htmlFor={`${formId}-upstream`} className="grid min-w-0 gap-1">
        Upstream ref
        <Input
          id={`${formId}-upstream`}
          name="upstreamRef"
          required={refsRequired}
          placeholder="Branch and commit"
        />
      </label>
      <label htmlFor={`${formId}-evidence`} className="grid min-w-0 gap-1">
        Evidence
        <Textarea
          id={`${formId}-evidence`}
          name="evidence"
          rows={2}
          placeholder="What checks or code support this verdict?"
          required
        />
      </label>
      <p className="text-muted-foreground">
        Both refs are required unless evidence is incomplete.
      </p>
      <Button type="submit" size="xs" className="justify-self-end">
        Save result
      </Button>
    </form>
  );
}
