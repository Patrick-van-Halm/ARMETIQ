import { Channel, invoke } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type TerminalStatus, terminalDirectory } from "./console-layout";
import type { ConsoleTask } from "./console-task";
import { findInTerminal } from "./terminal-buffer";
import { devUrls } from "./terminal-link-targets";
import { publishDevUrl, registerTerminalLinks } from "./terminal-links";
import { type TerminalControls, TerminalTools } from "./terminal-tools";

type Output =
  | { type: "data"; data: number[] }
  | { type: "exit"; error?: string };

export function ConsoleTerminal({
  id,
  cwd,
  profile,
  task,
  fontSize,
  status,
  onStatus,
  onReplay,
}: {
  id: string | undefined;
  cwd: string;
  profile: string;
  task: ConsoleTask | undefined;
  fontSize: number;
  status: TerminalStatus;
  onStatus: (id: string, status: TerminalStatus) => void;
  onReplay: () => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const updateFontSize = useRef<((size: number) => void) | null>(null);
  const currentFontSize = useEffectEvent(() => fontSize);
  const reportStatus = useEffectEvent(onStatus);
  const [controls, setControls] = useState<TerminalControls | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const program = task?.kind ?? "shell";
  const [notice, setNotice] = useState({
    text: `Starting ${program}…`,
    error: false,
  });

  useEffect(() => {
    const node = viewport.current;
    if (!node || !id) return;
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

    let disposed = false;
    let running = false;
    let exited = false;
    const actionError = (text: string) => {
      if (!disposed) setNotice({ text, error: true });
    };
    const copy = () => {
      const selection = terminal.getSelection();
      if (selection) {
        void navigator.clipboard
          .writeText(selection)
          .catch(() => actionError("Could not copy terminal selection."));
      }
    };
    const paste = () => {
      if (running) {
        void navigator.clipboard.readText().then(
          (text) => {
            if (!disposed && running) terminal.paste(text);
          },
          () => actionError("Could not read the clipboard."),
        );
      }
    };
    setControls({
      find: (query, backwards, repeat) =>
        findInTerminal(terminal, query, backwards, repeat),
      focus: () => terminal.focus(),
      clear: () => terminal.clear(),
      copy,
      paste,
      quote: () => {
        const detail = terminal.getSelection();
        if (detail.trim())
          window.dispatchEvent(new CustomEvent("armetiq:quote", { detail }));
      },
    });
    terminal.onSelectionChange(() => setHasSelection(terminal.hasSelection()));
    terminal.attachCustomKeyEventHandler((event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return true;
      if (event.code === "Backquote" && !event.shiftKey) return false;
      if (!event.shiftKey && event.code === "KeyF") {
        if (event.type === "keydown") {
          event.preventDefault();
          setSearchOpen(true);
        }
        return false;
      }
      if (!event.shiftKey || (event.code !== "KeyC" && event.code !== "KeyV"))
        return true;
      if (event.type === "keydown") {
        event.preventDefault();
        if (event.code === "KeyC") copy();
        else paste();
      }
      return false;
    });
    registerTerminalLinks(terminal, cwd, actionError);
    const seenUrls = new Set<string>();
    let previousCursor = 0;
    terminal.onWriteParsed(() => {
      const buffer = terminal.buffer.active;
      const cursor = buffer.baseY + buffer.cursorY;
      let first = Math.max(0, Math.min(previousCursor, buffer.baseY));
      previousCursor = cursor;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
      let text = "";
      for (let row = first; row <= cursor; row++) {
        const line = buffer.getLine(row);
        const wraps = buffer.getLine(row + 1)?.isWrapped;
        text += (line?.translateToString(!wraps) ?? "") + (wraps ? "" : "\n");
      }
      for (const { url } of devUrls(text)) {
        if (seenUrls.has(url)) continue;
        if (seenUrls.size >= 64) {
          const oldest = seenUrls.values().next().value;
          if (oldest) seenUrls.delete(oldest);
        }
        seenUrls.add(url);
        publishDevUrl(url);
      }
    });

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
        reportStatus(id, message.error ? "failed" : "finished");
        setNotice({
          text:
            message.error ??
            (program === "shell"
              ? "Shell exited."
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
      reportStatus(id, "running");
      terminal.options.disableStdin = false;
      flushOutput();
      setNotice({ text: "", error: false });
      if (
        initialSize.cols !== terminal.cols ||
        initialSize.rows !== terminal.rows
      )
        syncSize();
    });
    void opened.catch((error: unknown) => {
      if (disposed) return;
      reportStatus(id, "failed");
      report(`Could not start ${program}`, error);
    });

    return () => {
      disposed = true;
      updateFontSize.current = null;
      observer.disconnect();
      terminal.dispose();
      if (!exited) {
        void opened.then(
          () =>
            invoke("terminal_close", { id }).catch((error: unknown) =>
              console.error("Could not close terminal tab", error),
            ),
          () => undefined,
        );
      }
    };
  }, [id, cwd, profile, task, program]);

  useEffect(() => {
    updateFontSize.current?.(fontSize);
  }, [fontSize]);

  const replay = task
    ? id
      ? "Rerun task"
      : "Run task"
    : id
      ? "Restart shell"
      : "Start shell";
  return (
    <>
      <TerminalTools
        controls={controls}
        directory={terminalDirectory(cwd, profile)}
        replay={replay}
        onReplay={onReplay}
        canReplay={status !== "starting"}
        canCopy={hasSelection}
        canPaste={status === "running"}
        searchOpen={searchOpen}
        onSearchChange={setSearchOpen}
      />
      {!id && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-2 text-sm text-muted-foreground">
          <p>Restored tab. Nothing was started automatically.</p>
          <Button size="sm" variant="outline" onClick={onReplay}>
            {replay}
          </Button>
        </div>
      )}
      {id && notice.text && (
        <p
          role="status"
          className={`shrink-0 px-1 pb-1 text-xs ${notice.error ? "text-destructive" : "text-muted-foreground"}`}
        >
          {notice.text}
        </p>
      )}
      {id && (
        <div
          ref={viewport}
          className="min-h-0 flex-1 overflow-hidden bg-sidebar text-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/40"
        />
      )}
    </>
  );
}
