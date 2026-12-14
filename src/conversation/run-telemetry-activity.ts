import type { TraceEvent } from "../engine/run-trace";
import type { TraceGroup } from "./trace-runs";

export type ActivityFilter =
  | { readonly kind: "failures" }
  | { readonly kind: "model" | "tool" | "reason"; readonly label: string };

type ActivityCount = { label: string; count: number; failed: number };

function modelLabel(event: TraceEvent) {
  const responseModel = event.meta?.responseModel;
  const reported = typeof responseModel === "string" && responseModel;
  const model = reported || event.model || "Unknown model";
  return event.provider ? `${model} · ${event.provider}` : model;
}

function failureReason(event: TraceEvent) {
  const category = event.meta?.errorCategory;
  if (typeof category === "string") return category.replaceAll("_", " ");
  if (event.kind === "model") return "Model response failed";
  if (event.kind === "tool") return "Tool execution failed";
  return event.name;
}

function addCount(
  counts: Map<string, ActivityCount>,
  label: string,
  failed = false,
) {
  const row = counts.get(label);
  if (row) {
    row.count += 1;
    if (failed) row.failed += 1;
  } else {
    counts.set(label, { label, count: 1, failed: Number(failed) });
  }
}

function ranked(counts: Map<string, ActivityCount>) {
  return [...counts.values()].sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label),
  );
}

function failureReasons({ run, steps }: TraceGroup) {
  const reasons = new Set<string>();
  for (const step of steps) {
    if (step.status === "error") reasons.add(failureReason(step));
  }
  if (run?.status === "error" && !reasons.size) {
    reasons.add("No failure details recorded");
  }
  return reasons;
}

export function analyzeActivity(groups: readonly TraceGroup[]) {
  const models = new Map<string, ActivityCount>();
  const tools = new Map<string, ActivityCount>();
  const reasons = new Map<string, ActivityCount>();
  const failures = new Set<TraceGroup>();
  const runStatus = { completed: 0, error: 0, aborted: 0, running: 0 };
  let modelAttempts = 0;
  for (const group of groups) {
    if (group.run) runStatus[group.run.status] += 1;
    for (const step of group.steps) {
      if (step.kind === "model") {
        modelAttempts += 1;
        addCount(models, modelLabel(step), step.status === "error");
      } else if (step.kind === "tool") {
        addCount(tools, step.name, step.status === "error");
      }
    }
    const labels = failureReasons(group);
    if (labels.size) failures.add(group);
    for (const label of labels) addCount(reasons, label);
  }
  return {
    failures,
    models: ranked(models),
    tools: ranked(tools),
    reasons: ranked(reasons),
    modelAttempts,
    runStatus,
  };
}

export function filterActivity(
  groups: readonly TraceGroup[],
  filter: ActivityFilter | undefined,
  failures: ReadonlySet<TraceGroup>,
): readonly TraceGroup[] {
  if (!filter) return groups;
  if (filter.kind === "failures")
    return groups.filter((group) => failures.has(group));
  return groups.filter((group) => {
    const { steps } = group;
    if (filter.kind === "model") {
      return steps.some(
        (step) => step.kind === "model" && modelLabel(step) === filter.label,
      );
    }
    if (filter.kind === "tool") {
      return steps.some(
        (step) => step.kind === "tool" && step.name === filter.label,
      );
    }
    return failureReasons(group).has(filter.label);
  });
}
