import { InlineError } from "@/components/ui/inline-error";
import type { Repo } from "./api-map-model";
import type { Freshness } from "./use-api-map";

export function RepoProblems({ repos }: { repos: Repo[] }) {
  return (
    <>
      {repos.map((repo) =>
        repo.error ? (
          <InlineError
            key={repo.id}
            compact
            message={`${repo.label} (${repo.target}) could not be scanned.`}
            detail={
              repo.stale
                ? "Showing its last known endpoints. ARMETIQ keeps retrying."
                : repo.error
            }
          />
        ) : (
          repo.truncated && (
            <p key={repo.id} className="text-xs text-muted-foreground">
              {repo.label} has more matches than ARMETIQ shows; some endpoints
              may be missing.
            </p>
          )
        ),
      )}
    </>
  );
}

export function LiveStatus({
  scanning,
  updatedAt,
  freshness,
}: {
  scanning: boolean;
  updatedAt: Date | null;
  freshness: Freshness;
}) {
  const time = updatedAt?.toLocaleTimeString();
  let label = "Scanning…";
  if (time)
    label =
      freshness.mode === "watching"
        ? `Watching files · updated ${time}`
        : `Live · checked ${time}`;
  const reason = freshness.mode === "polling" ? freshness.reason : undefined;
  return (
    <p
      role="status"
      title={reason}
      className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
    >
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-full ${scanning ? "bg-warning motion-safe:animate-pulse" : "bg-success"}`}
      />
      {label}
      {reason && <span className="sr-only">. {reason}</span>}
    </p>
  );
}
