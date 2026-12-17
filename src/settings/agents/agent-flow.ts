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
      ? profile.flow.routes.map(({ agent, validators }) => ({
          agent: keyOf(agent),
          validators: validators.map(keyOf),
        }))
      : profile.cases.map(({ name }) => ({
          agent: keyOf(name),
          validators: [],
        })),
  };
}

export function removedCases(routes: AgentRoute[], key: string): Set<string> {
  const validators = routes.find(({ agent }) => agent === key)?.validators;
  const shared = new Set(
    routes
      .filter(({ agent }) => agent !== key)
      .flatMap(({ validators }) => validators),
  );
  return new Set([
    key,
    ...(validators ?? []).filter((item) => !shared.has(item)),
  ]);
}

export function saveWorkflow({
  cases,
  routes,
}: WorkflowDraft): Pick<AgentProfile, "cases" | "flow"> {
  const names = new Map(
    cases.map(({ key, value }) => [key, value.name.trim()]),
  );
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
    ...(routes.length > 0 && {
      flow: {
        routes: routes.map(({ agent, validators }) => ({
          agent: names.get(agent) ?? "",
          validators: validators.map((key) => names.get(key) ?? ""),
        })),
      },
    }),
  };
}
