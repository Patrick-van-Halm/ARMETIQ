import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { errorText } from "../engine/pi-events";

export type Skills = {
  skills: {
    path: string;
    name: string;
    added: boolean;
    builtin: boolean;
    enabled: boolean;
  }[];
  scopes: {
    id: string;
    label: string;
    current: boolean;
    inherits: string | null;
  }[];
  overrides: Record<string, Record<string, boolean>>;
  project_skills: string[];
};

type Edit =
  | { action: "add" | "remove"; path: string }
  | { action: "projectSkills"; scope: string; allowed: boolean }
  | {
      action: "toggle";
      path: string;
      scope: string | null;
      enabled: boolean | null;
    };

export function useSkillSettings() {
  const [data, setData] = useState<Skills | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: retry reruns the native read
  useEffect(() => {
    let current = true;
    void invoke<Skills>("skill_settings").then(
      (result) => {
        if (current) setData(result);
      },
      (error) => {
        if (current) setError(errorText(error, "Could not load skills."));
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  async function update(edit: Edit | "pick") {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      if (edit === "pick") {
        const path = await invoke<string | null>("browse_workspace_folder");
        if (!path) return;
        edit = { action: "add", path };
      }
      setData(await invoke<Skills>("edit_skill_settings", { edit }));
      setSaved(true);
    } catch (error) {
      setError(errorText(error, "Could not save skill settings."));
    } finally {
      setBusy(false);
    }
  }

  function retry() {
    setError(null);
    setAttempt((n) => n + 1);
  }

  return { data, busy, error, saved, update, retry };
}
