export type ConsoleTask =
  | { kind: "script"; name: string }
  | { kind: "command"; name: string; executable: string; args: string[] };

export type ConsoleRun = { id: string; cwd: string; task: ConsoleTask };
export type RunConsoleTask = (cwd: string, task: ConsoleTask) => void;
