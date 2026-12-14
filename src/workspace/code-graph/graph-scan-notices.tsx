import { InlineError } from "@/components/ui/inline-error";
import type { GraphScope } from "./workspace-graph-model";

export function GraphScanError({
  errors,
  partial,
  retry,
  scanning,
}: {
  errors: string[];
  partial: boolean;
  retry: () => void;
  scanning: boolean;
}) {
  return (
    <InlineError
      compact
      className="m-3 w-auto shrink-0"
      message={
        partial
          ? "Some sources could not be scanned. Showing partial or last-known results."
          : "Could not scan the workspace. No scan results are available."
      }
      detail={errors.join("\n")}
      action={{ label: "Retry", onClick: retry, disabled: scanning }}
    />
  );
}

export function GraphNotice({
  loading,
  empty,
  scope,
  filtered,
  hideExternal,
}: {
  loading: boolean;
  empty: boolean;
  scope: GraphScope;
  filtered: boolean;
  hideExternal: boolean;
}) {
  if (!loading && !empty) return null;
  const message = loading
    ? "Scanning workspace files and APIs…"
    : scope === "package" && hideExternal
      ? "External dependencies are hidden."
      : filtered
        ? "Nothing matches your filters."
        : scope === "package"
          ? "No packages found in the workspace."
          : scope === "api"
            ? "No APIs found in the workspace."
            : "No projects to show.";
  return (
    <p
      className="pointer-events-none absolute top-0 left-0 p-3 text-sm text-muted-foreground"
      role="status"
    >
      {message}
    </p>
  );
}
