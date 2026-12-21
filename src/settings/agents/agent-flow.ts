import type {
  AgentCase,
  AgentProfile,
  AgentRoute,
} from "../../engine/pi-workspace-state";

type CaseDraft = {
  key: string;
  value: Omit<AgentCase, "dependsOn">;
  dependencyKeys?: string[] | undefined;
};
export type WorkflowDraft = { cases: CaseDraft[]; routes: AgentRoute[] };

export function canSetRouteNext(
  routes: ReadonlyMap<string, AgentRoute>,
  agent: string,
  next: string | undefined,
): boolean {
  const visited = new Set([agent]);
  for (let key = next; key !== undefined; key = routes.get(key)?.next) {
    if (visited.has(key) || !routes.has(key)) return false;
    visited.add(key);
  }
  return routes.has(agent);
}

export function draftWorkflow(profile: AgentProfile): WorkflowDraft {
  // Keep references stable when a role is renamed in the editor.
  const keyOf = (name: string) => `saved:${name}`;
  return {
    cases: profile.cases.map(({ dependsOn, ...value }) => ({
      key: keyOf(value.name),
      value,
      ...(dependsOn && { dependencyKeys: dependsOn.map(keyOf) }),
    })),
    routes: profile.flow
      ? profile.flow.routes.map(({ agent, validators, next }) => ({
          agent: keyOf(agent),
          validators: validators.map(keyOf),
          ...(next && { next: keyOf(next) }),
        }))
      : profile.cases.map(({ name }) => ({
          agent: keyOf(name),
          validators: [],
        })),
  };
}

export function saveWorkflow({
  cases,
  routes,
}: WorkflowDraft): Pick<AgentProfile, "cases" | "flow"> {
  const names = new Map(
    cases.map(({ key, value }) => [key, value.name.trim()]),
  );
  const assigned = new Set(
    routes.flatMap(({ agent, validators }) => [agent, ...validators]),
  );
  const unlinkedValidators = cases
    .filter(({ key }) => !assigned.has(key))
    .map(({ value }) => value.name.trim());
  return {
    cases: cases.map(({ value, dependencyKeys }) => ({
      ...value,
      name: value.name.trim(),
      description: value.description.trim(),
      ...(dependencyKeys && {
        dependsOn: dependencyKeys.flatMap((key) => {
          const name = names.get(key);
          return name ? [name] : [];
        }),
      }),
    })),
    ...(cases.length > 0 && {
      flow: {
        ...(unlinkedValidators.length > 0 && { unlinkedValidators }),
        routes: routes.map(({ agent, validators, next }) => {
          const destination = next && names.get(next);
          return {
            agent: names.get(agent) ?? "",
            validators: validators.map((key) => names.get(key) ?? ""),
            ...(destination && { next: destination }),
          };
        }),
      },
    }),
  };
}
