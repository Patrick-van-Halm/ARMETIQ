import { useState } from "react";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Kbd } from "../components/ui/kbd";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import type { Command, DesktopPage } from "../use-app-hotkeys";
import {
  activities,
  clearActivities,
  type Destination,
  preference,
  savePreference,
} from "./activity";
import { Recovery } from "./recovery-panel";

const titles = {
  commands: "Commands",
  shortcuts: "Keyboard shortcuts",
  preferences: "Desktop preferences",
  activity: "Notification history",
  recovery: "Recover work",
};
const hints = [
  ["Switch checkout", "Ctrl+Tab"],
  ["Switch conversation", "Ctrl+↑ / ↓"],
  ["New line in a prompt", "Shift+Enter"],
  ["Close the current menu", "Esc"],
  ["Rename focused item", "F2"],
  ["Browser address", "Ctrl+L"],
  ["Annotate page", "Ctrl+Shift+A"],
  ["Device preview", "Ctrl+Shift+M"],
  ["Reset terminal zoom", "Ctrl+0"],
  ["Save file", "Ctrl+S"],
];

export function applyScale() {
  const scale = Number(preference("scale"));
  document.documentElement.style.fontSize = `${scale >= 85 && scale <= 150 ? scale : 100}%`;
}
export function DesktopPreferencesPanel() {
  const [reset, setReset] = useState(0);
  return (
    <div className="space-y-4">
      <Preferences key={reset} />
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          for (const [key, value] of Object.entries({
            startup: "continue",
            scale: "100",
            attention: "true",
            failure: "true",
            finished: "true",
            names: "false",
            "quiet-start": "",
            "quiet-end": "",
          }))
            savePreference(key, value);
          applyScale();
          setReset((n) => n + 1);
        }}
      >
        Reset desktop preferences
      </Button>
    </div>
  );
}
function Preferences() {
  const [scale, setScale] = useState(preference("scale") ?? "100");
  return (
    <div className="grid gap-4">
      <label className="flex items-center justify-between gap-2">
        On startup
        <select
          className="h-8 rounded-md border border-border bg-background px-2"
          defaultValue={preference("startup") ?? "continue"}
          onChange={(event) => savePreference("startup", event.target.value)}
        >
          <option value="continue">Continue where I left off</option>
          <option value="project">Open last project</option>
          <option value="fresh">Start fresh</option>
        </select>
      </label>
      <label className="flex items-center justify-between gap-2">
        Text size
        <input
          type="range"
          min={85}
          max={150}
          step={5}
          value={scale}
          onChange={(event) => {
            setScale(event.target.value);
            savePreference("scale", event.target.value);
            applyScale();
          }}
        />
        <span className="w-12 text-right tabular-nums">{scale}%</span>
      </label>
      <fieldset className="grid gap-2 border-t pt-3">
        <legend>Windows notifications</legend>
        {Object.entries({
          attention: "Input needed",
          finished: "Run finished",
          failure: "Run failed",
          names: "Include project and conversation names",
        }).map(([key, label]) => (
          <label key={key} className="flex items-center gap-2">
            <input
              type="checkbox"
              defaultChecked={
                key === "names"
                  ? preference(key) === "true"
                  : preference(key) !== "false"
              }
              onChange={(event) =>
                savePreference(key, String(event.target.checked))
              }
            />
            {label}
          </label>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          Quiet hours{" "}
          {["start", "end"].map((key) => (
            <input
              key={key}
              aria-label={`Quiet hours ${key}`}
              className="h-8 rounded-md border border-border bg-background px-2"
              type="time"
              defaultValue={preference(`quiet-${key}`)}
              onChange={(event) =>
                savePreference(`quiet-${key}`, event.target.value)
              }
            />
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Local time. Clear either time to disable quiet hours.
        </p>
      </fieldset>
    </div>
  );
}

type Pi = ReturnType<typeof usePiWorkspace>;
export function CommandDialog({
  page,
  commands,
  close,
  pi,
  navigate,
}: {
  page: DesktopPage;
  commands: Command[];
  close: () => void;
  pi: Pi;
  navigate: (destination: Destination) => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [history, setHistory] = useState(activities);
  const search = page === "commands" || page === "shortcuts";
  const matches = (label: string) =>
    label.toLowerCase().includes(query.trim().toLowerCase());
  const results = commands.filter(
    (c) =>
      (page === "commands" || c.shortcut) &&
      matches(`${c.label} ${c.shortcut ?? ""}`),
  );
  const other =
    page === "shortcuts" ? hints.filter((row) => matches(row.join(" "))) : [];
  function run(action: () => void) {
    close();
    requestAnimationFrame(action);
  }
  return (
    <Dialog
      open
      onOpenChange={(visible) => {
        if (!visible) close();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>{titles[page]}</DialogTitle>
        <DialogDescription className="sr-only">
          Choose an action or press Escape to return.
        </DialogDescription>
        {search && (
          <>
            <Input
              aria-label="Search commands and shortcuts"
              placeholder="Type a command or shortcut…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSelected(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  const command = results[selected];
                  if (command && !command.disabled) run(command.run);
                }
                if (
                  results.length &&
                  (event.key === "ArrowDown" || event.key === "ArrowUp")
                ) {
                  event.preventDefault();
                  const index =
                    (selected +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      results.length) %
                    results.length;
                  setSelected(index);
                  document
                    .getElementById(`command-${index}`)
                    ?.scrollIntoView({ block: "nearest" });
                }
              }}
            />
            <div className="max-h-[48vh] overflow-y-auto">
              {results.map((command, i) => (
                <Button
                  key={command.label}
                  id={`command-${i}`}
                  className="w-full justify-between"
                  disabled={command.disabled}
                  variant={i === selected ? "secondary" : "ghost"}
                  onClick={() => run(command.run)}
                >
                  {command.label}
                  {command.shortcut && <Kbd>{command.shortcut}</Kbd>}
                </Button>
              ))}
              {other.map(([label, keys]) => (
                <div className="flex justify-between px-3 py-2" key={label}>
                  {label}
                  <Kbd>{keys}</Kbd>
                </div>
              ))}
              {!results.length && !other.length && (
                <p role="status">No matches.</p>
              )}
            </div>
          </>
        )}
        {page === "preferences" && <DesktopPreferencesPanel />}
        {page === "activity" && (
          <div>
            {!history.length ? (
              <p>No notifications yet.</p>
            ) : (
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  clearActivities();
                  setHistory([]);
                }}
              >
                Clear history
              </Button>
            )}
            {history.map((item) => {
              const dest = item.destination;
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 border-b py-2"
                >
                  <div className="min-w-0 break-words">
                    <p>{item.message}</p>
                    <time className="text-xs text-muted-foreground">
                      {new Date(item.time).toLocaleString()}
                    </time>
                  </div>
                  {dest && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => run(() => navigate(dest))}
                    >
                      Open
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {page === "recovery" && (
          <Recovery pi={pi} open={(dest) => run(() => navigate(dest))} />
        )}
      </DialogContent>
    </Dialog>
  );
}
