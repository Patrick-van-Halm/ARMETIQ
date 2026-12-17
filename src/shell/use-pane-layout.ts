import { useCallback, useEffect, useState } from "react";
import { preference, savePreference } from "../desktop/activity";
import { readTodosExpanded, writeTodosExpanded } from "../todos/todo-store";
import { browserPaneKey, readPanes } from "./pane-state";

/** Which panes are open. Browser, Code Graph and Files/Todos share the right-hand space. */
export function usePaneLayout() {
  const [browserOpen, setBrowserOpen] = useState(false);
  const [apiMapOpen, setApiMapOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [todosOpen, setTodosOpen] = useState(readTodosExpanded);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [todosFocus, setTodosFocus] = useState(0);
  useEffect(() => writeTodosExpanded(todosOpen), [todosOpen]);

  const showPreview = useCallback(() => {
    setBrowserOpen(false);
    setApiMapOpen(false);
    setTodosOpen(false);
  }, []);
  const showFiles = useCallback(() => {
    showPreview();
    setFilesOpen(true);
  }, [showPreview]);
  const closeFiles = useCallback(() => setFilesOpen(false), []);
  const toggleFiles = useCallback(() => {
    showPreview();
    setFilesOpen((open) => !open);
  }, [showPreview]);
  const toggleBrowser = useCallback(() => {
    setFilesOpen(false);
    setApiMapOpen(false);
    setBrowserOpen((open) => !open);
  }, []);
  const showBrowser = useCallback(() => {
    setFilesOpen(false);
    setApiMapOpen(false);
    setBrowserOpen(true);
  }, []);
  const toggleApiMap = useCallback(() => {
    setFilesOpen(false);
    setBrowserOpen(false);
    setApiMapOpen((open) => !open);
  }, []);
  const showTodos = useCallback(() => {
    setFilesOpen(false);
    setBrowserOpen(false);
    setTodosOpen(true);
  }, []);
  // Opening Todos focuses quick-add.
  const toggleTodos = () => {
    setFilesOpen(false);
    if (!todosOpen) setTodosFocus((n) => n + 1);
    setTodosOpen(!todosOpen);
  };
  const toggleConsole = useCallback(() => setConsoleOpen((open) => !open), []);

  return {
    browserOpen,
    apiMapOpen,
    filesOpen,
    todosOpen,
    consoleOpen,
    todosFocus,
    setApiMapOpen,
    setBrowserOpen,
    setConsoleOpen,
    setFilesOpen,
    setTodosOpen,
    showFiles,
    showPreview,
    closeFiles,
    toggleFiles,
    toggleBrowser,
    showBrowser,
    toggleApiMap,
    showTodos,
    toggleTodos,
    toggleConsole,
  };
}

/** Browser visibility follows the chat; other panes follow the checkout. */
export function usePanePersistence(
  paneKey: string | undefined,
  browserProfile: string,
  layout: ReturnType<typeof usePaneLayout>,
) {
  const {
    browserOpen,
    consoleOpen,
    filesOpen,
    apiMapOpen,
    todosOpen,
    setBrowserOpen,
    setConsoleOpen,
    setFilesOpen,
    setApiMapOpen,
    setTodosOpen,
  } = layout;
  const [previous, setPrevious] = useState<{
    paneKey: string | undefined;
    browserProfile: string;
  }>();
  if (
    previous?.paneKey !== paneKey ||
    previous?.browserProfile !== browserProfile
  ) {
    const saved = readPanes(paneKey, browserProfile, preference);
    setPrevious({ paneKey, browserProfile });
    setBrowserOpen(saved.browser);
    setConsoleOpen(saved.console);
    setFilesOpen(saved.files);
    setApiMapOpen(saved.graph);
    setTodosOpen(saved.todos ?? readTodosExpanded());
  }
  useEffect(() => {
    if (!browserProfile) return;
    const key = browserPaneKey(browserProfile);
    if ((preference(key) === "true") !== browserOpen)
      savePreference(key, String(browserOpen));
  }, [browserProfile, browserOpen]);
  useEffect(() => {
    if (!paneKey) return;
    const value = [
      consoleOpen && "console",
      filesOpen && "files",
      apiMapOpen && "graph",
      todosOpen && "todos",
    ]
      .filter(Boolean)
      .join(",");
    if (preference(`panes:${paneKey}`) !== value)
      savePreference(`panes:${paneKey}`, value);
  }, [paneKey, consoleOpen, apiMapOpen, filesOpen, todosOpen]);
}
