import type { FlowStage, SubagentRun } from "../engine/pi-events";

/** Rows that belong to one stage, or to no flow (planning helpers), in display order. */
export type FlowSection<T> = {
  key: string;
  agent?: string;
  /** Undefined for workers outside the flow. */
  stage: number | undefined;
  stages: number | undefined;
  rows: T[];
};

/** Separate concurrent assignments, even when they use the same validator. */
export function flowSections<T>(
  rows: T[],
  run: (row: T) => Pick<SubagentRun, "flow">,
): FlowSection<T>[] {
  const helpers: T[] = [];
  const routes = new Map<string, FlowSection<T>>();
  const stages = new Map<number, FlowSection<T>>();
  for (const row of rows) {
    const flow = run(row).flow;
    if (!flow) {
      helpers.push(row);
      continue;
    }
    if (flow.agent) {
      const section = routes.get(flow.runId) ?? {
        key: flow.runId,
        agent: flow.agent,
        stage: flow.stage,
        stages: flow.stages,
        rows: [],
      };
      section.rows.push(row);
      routes.set(flow.runId, section);
      continue;
    }
    const section = stages.get(flow.stage) ?? {
      key: `stage:${flow.stage}`,
      stage: flow.stage,
      stages: flow.stages,
      rows: [],
    };
    section.rows.push(row);
    stages.set(flow.stage, section);
  }
  for (const section of routes.values()) {
    section.rows.sort(
      (a, b) => (run(a).flow?.stage ?? 0) - (run(b).flow?.stage ?? 0),
    );
  }
  const ordered = [...stages.values()].sort(
    (a, b) => (a.stage ?? 0) - (b.stage ?? 0),
  );
  return [
    ...(helpers.length
      ? [
          {
            key: "helpers",
            stage: undefined,
            stages: undefined,
            rows: helpers,
          },
        ]
      : []),
    ...routes.values(),
    ...ordered,
  ];
}

/** What a validator reviews, using the reviewed cases' models from the same flow run.
 * `summary` names models, e.g. "Reviews Implementer (Claude Opus 5.5)"; `detail` adds each provider, which tells apart the same model on two providers. */
export function reviewsText(
  run: Pick<SubagentRun, "flow">,
  peers: Pick<SubagentRun, "flow" | "model">[],
) {
  const { flow } = run;
  if (!flow?.validates?.length) return undefined;
  const targets = flow.validates.map((name) => {
    const source = peers.find(
      (peer) => peer.flow?.runId === flow.runId && peer.flow.name === name,
    );
    const provider = source?.flow?.provider;
    return {
      summary: source ? `${name} (${source.model})` : name,
      detail: source
        ? `${name} (${[source.model, provider && `via ${provider}`].filter(Boolean).join(" ")})`
        : name,
    };
  });
  return {
    summary: `Reviews ${targets.map(({ summary }) => summary).join(", ")}`,
    detail: `Reviews ${targets.map(({ detail }) => detail).join(", ")}`,
  };
}

export type Reviews = NonNullable<ReturnType<typeof reviewsText>>;

const resetTime = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

/** "Waiting for quota reset 14:05" while a case waits out its provider quota. */
export function quotaWaitText(run: Pick<SubagentRun, "flow">) {
  const until = run.flow?.waitUntil;
  return until === undefined
    ? undefined
    : `Waiting for quota reset ${resetTime.format(until)}`;
}

/** "Claude Opus 5.5 → GPT-5.5 (quota fallback)" after a quota fallback, otherwise the model. */
export function modelText(run: Pick<SubagentRun, "flow" | "model">) {
  const from = run.flow?.fallbackFrom;
  if (!from) return run.model;
  // The same model on another provider is told apart by the provider.
  const to =
    from === run.model && run.flow?.provider
      ? `${run.model} via ${run.flow.provider}`
      : run.model;
  return `${from} → ${to} (quota fallback)`;
}

export const stageLabel = (stage: number, stages: number) =>
  stages > 1 ? `Stage ${stage} of ${stages}` : "Flow cases";

/** The furthest stage any row reached, e.g. "Stage 2 of 3". */
export function currentStage(flows: (FlowStage | undefined)[]) {
  if (flows.some((flow) => flow?.agent)) return undefined;
  let latest: FlowStage | undefined;
  for (const flow of flows)
    if (flow && (!latest || flow.stage > latest.stage)) latest = flow;
  return latest && latest.stages > 1
    ? `Stage ${latest.stage} of ${latest.stages}`
    : undefined;
}

export const handoffText = {
  finished:
    "Flow finished. Review the results; your next reply goes to the orchestrator.",
  interrupted:
    "Flow stopped early, so later stages may not have run. Review the results before deciding what to do next.",
} satisfies Record<NonNullable<FlowStage["handoff"]>, string>;

/** Drops the handoff note the engine appends to the last case's transcript; the flow block shows it once. */
export function flowTranscript(run: SubagentRun): SubagentRun["transcript"] {
  const last = run.transcript.at(-1);
  return !run.flow?.agent &&
    run.flow?.handoff &&
    last?.role === "orchestrator" &&
    last.text.startsWith("Agent flow ")
    ? run.transcript.slice(0, -1)
    : run.transcript;
}

/** The engine prefixes the last report with its handoff note, which the flow block shows on its own. */
export function flowReportText(run: SubagentRun, text: string) {
  if (run.flow?.agent || !run.flow?.handoff || !text.startsWith("Agent flow "))
    return text;
  const split = text.indexOf("\n\n");
  return split < 0 ? "" : text.slice(split + 2);
}
