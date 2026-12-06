import { Channel, invoke } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ConsoleTask } from "./console-task";

type Output =
  | { type: "data"; data: number[] }
  | { type: "exit"; error?: string };

export function ConsoleTerminal({
  id,
  cwd,
  profile,
  task,
  fontSize,
}: {
  id: string;
  cwd: string;
  profile: string;
  task: ConsoleTask | undefined;
  fontSize: number;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const updateFontSize = useRef<((size: number) => void) | null>(null);
  const currentFontSize = useEffectEvent(() => fontSize);
  const program = task?.kind ?? "shell";
  const [notice, setNotice] = useState({
    text: `Starting ${program}…`,
    error: false,
  });

  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const colors = getComputedStyle(node);
    const terminal = new Terminal({
      cursorBlink: true,
      disableStdin: true,
      fontFamily: colors.getPropertyValue("--font-mono").trim(),
      fontSize: currentFontSize(),
      theme: {
        background: colors.backgroundColor,
        foreground: colors.color,
        cursor: colors.getPropertyValue("--primary").trim(),
      },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(node);
    terminal.attachCustomKeyEventHandler(
      (event) =>
        !(
          event.code === "Backquote" &&
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey
        ),
    );

    let disposed = false;
    let running = false;
    let exited = false;
    const report = (operation: string, error: unknown) => {
      if (!disposed && !exited)
        setNotice({ text: `${operation}: ${String(error)}`, error: true });
    };
    const resize = () => {
      if (node.clientWidth && node.clientHeight) fit.fit();
    };
    updateFontSize.current = (size) => {
      if (terminal.options.fontSize === size) return;
      terminal.options.fontSize = size;
      resize();
    };
    const size = () => ({ cols: terminal.cols, rows: terminal.rows });
    const syncSize = () => {
      void invoke("terminal_resize", { id, ...size() }).catch(
        (error: unknown) => report("Could not resize terminal", error),
      );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    resize();
    terminal.onResize(() => {
      if (running) syncSize();
    });
    terminal.onData((data) => {
      if (running)
        void invoke("terminal_write", { id, data }).catch((error: unknown) =>
          report("Could not send input", error),
        );
    });

    // ConPTY may query the cursor before terminal_open resolves. Replay that
    // output once xterm can send its response back to the registered terminal.
    const pendingOutput: Uint8Array[] = [];
    function flushOutput() {
      for (const data of pendingOutput) terminal.write(data);
      pendingOutput.length = 0;
    }
    const output = new Channel<Output>((message) => {
      if (disposed) return;
      if (message.type === "data") {
        const data = Uint8Array.from(message.data);
        if (running) terminal.write(data);
        else pendingOutput.push(data);
      } else {
        flushOutput();
        running = false;
        exited = true;
        terminal.options.disableStdin = true;
        setNotice({
          text:
            message.error ??
            (program === "shell"
              ? "Shell exited. Open a new tab to start another."
              : program === "script"
                ? "Script finished."
                : "Command finished."),
          error: Boolean(message.error),
        });
      }
    });
    const initialSize = size();
    const opened = invoke("terminal_open", {
      id,
      cwd,
      profile,
      task,
      size: initialSize,
      output,
    }).then(() => {
      if (disposed || exited) return;
      running = true;
      terminal.options.disableStdin = false;
      flushOutput();
      setNotice({ text: "", error: false });
      if (
        initialSize.cols !== terminal.cols ||
        initialSize.rows !== terminal.rows
      )
        syncSize();
    });
    void opened.catch((error: unknown) =>
      report(`Could not start ${program}`, error),
    );

    return () => {
      disposed = true;
      updateFontSize.current = null;
      observer.disconnect();
      terminal.dispose();
      void opened.then(
        () =>
          invoke("terminal_close", { id }).catch((error: unknown) =>
            console.error("Could not close terminal tab", error),
          ),
        () => undefined,
      );
    };
  }, [id, cwd, profile, task, program]);

  useEffect(() => {
    updateFontSize.current?.(fontSize);
  }, [fontSize]);

  return (
    <>
      {notice.text && (
        <p
          role="status"
          className={`shrink-0 px-1 pb-1 text-xs ${notice.error ? "text-destructive" : "text-muted-foreground"}`}
        >
          {notice.text}
        </p>
      )}
      <div
        ref={viewport}
        className="min-h-0 flex-1 overflow-hidden bg-sidebar text-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/40"
      />
    </>
  );
}
