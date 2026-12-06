import { desktopPreferences } from "../settings/desktop-preferences";
export type CustomAction = {
  id: string;
  name: string;
  executable: string;
  args: string[];
};

function actionKey(project: string) {
  return `armetiq.custom-actions:${project}`;
}

function isCustomAction(value: unknown): value is CustomAction {
  return (
    value !== null &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string" &&
    "name" in value &&
    typeof value.name === "string" &&
    "executable" in value &&
    typeof value.executable === "string" &&
    "args" in value &&
    Array.isArray(value.args) &&
    value.args.every((arg: unknown) => typeof arg === "string")
  );
}

export function readCustomActions(project: string | undefined): CustomAction[] {
  if (!project) return [];
  try {
    const value: unknown = JSON.parse(
      desktopPreferences.read(actionKey(project)) ?? "[]",
    );
    return Array.isArray(value) ? value.filter(isCustomAction) : [];
  } catch {
    return [];
  }
}

export function writeCustomActions(project: string, actions: CustomAction[]) {
  desktopPreferences.write(actionKey(project), JSON.stringify(actions));
}
