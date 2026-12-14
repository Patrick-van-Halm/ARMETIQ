import type { IssueLink } from "./issue-tracker";
import { sourceKey } from "./issue-tracker";
import { isTodoScope, type TodoScope } from "./todo-capture";

export type ValidationSession = TodoScope & {
  sessionId: string;
  checkout: string;
  branch: string | null;
  issueVersion: string;
};

export const validationVerdicts = [
  "Fixed upstream",
  "Fixed only locally",
  "Partly fixed",
  "Not fixed",
  "Incomplete evidence",
] as const;

type ValidationVerdict = (typeof validationVerdicts)[number];

export type IssueValidation = {
  session: ValidationSession;
  verdict: ValidationVerdict;
  localRef: string;
  upstreamRef: string;
  evidence: string;
  recordedAt: string;
};

export function issueVersion(issue: IssueLink) {
  return JSON.stringify([
    issue.updatedAt,
    issue.state,
    issue.url,
    sourceKey(issue.source),
  ]);
}

export function isValidationSession(
  value: unknown,
): value is ValidationSession {
  return (
    isTodoScope(value) &&
    "sessionId" in value &&
    typeof value.sessionId === "string" &&
    "checkout" in value &&
    typeof value.checkout === "string" &&
    "branch" in value &&
    (typeof value.branch === "string" || value.branch === null) &&
    "issueVersion" in value &&
    typeof value.issueVersion === "string"
  );
}

export function isIssueValidation(value: unknown): value is IssueValidation {
  return (
    typeof value === "object" &&
    value !== null &&
    "session" in value &&
    isValidationSession(value.session) &&
    "verdict" in value &&
    validationVerdicts.some((verdict) => verdict === value.verdict) &&
    "localRef" in value &&
    typeof value.localRef === "string" &&
    "upstreamRef" in value &&
    typeof value.upstreamRef === "string" &&
    "evidence" in value &&
    typeof value.evidence === "string" &&
    "recordedAt" in value &&
    typeof value.recordedAt === "string"
  );
}

export function validationFreshness(
  validation: IssueValidation,
  issue: IssueLink,
  checkout: TodoScope & { branch: string | null },
) {
  const { session } = validation;
  if (session.root !== checkout.root) return "Stale for this checkout";
  if (session.branch && checkout.branch && session.branch !== checkout.branch)
    return "Stale: checkout branch changed";
  if (session.issueVersion !== issueVersion(issue))
    return "Stale: synced issue changed";
  return "Freshness unknown: current refs were not checked";
}
