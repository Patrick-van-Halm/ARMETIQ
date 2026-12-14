import { useCallback, useEffect, useState } from "react";
import { preference, savePreference } from "../desktop/activity";
import { readTodosExpanded, writeTodosExpanded } from "../todos/todo-store";

/** Which panes are open. Browser, Code Graph and Files/Todos share the right-hand space. */
export function usePaneLayout() {
  const [browserOpen, setBrowserOpen] = useState(false);
  const [apiMapOpen, setApiMapOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [todosOpen, setTodosOpen] = useState(readTodosExpanded);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [todosFocus, setTodosFocus] = useState(0);
  useEffect(() => writeTodosExpanded(todosOpen), [todosOpen]);

  const showFiles = useCallback(() => {
    setBrowserOpen(false);
    setApiMapOpen(false);
    setTodosOpen(false);
    setFilesOpen(true);
  }, []);
  const closeFiles = useCallback(() => setFilesOpen(false), []);
  const toggleFiles = useCallback(() => {
    setBrowserOpen(false);
    setApiMapOpen(false);
    setTodosOpen(false);
    setFilesOpen((open) => !open);
  }, []);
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

/** Each project remembers which panes it had open. */
export function usePanePersistence(
  paneKey: string | undefined,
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
  const [paneProject, setPaneProject] = useState(paneKey);
  if (paneProject !== paneKey) {
    const saved = preference(`panes:${paneKey}`)?.split(",");
    setPaneProject(paneKey);
    setBrowserOpen(saved?.includes("browser") ?? false);
    setConsoleOpen(saved?.includes("console") ?? false);
    setFilesOpen(saved?.includes("files") ?? false);
    setApiMapOpen(saved?.includes("graph") ?? false);
    setTodosOpen(saved ? saved.includes("todos") : readTodosExpanded());
  }
  useEffect(() => {
    if (!paneKey) return;
    const value = [
      browserOpen && "browser",
      consoleOpen && "console",
      filesOpen && "files",
      apiMapOpen && "graph",
      todosOpen && "todos",
    ]
      .filter(Boolean)
      .join(",");
    if (preference(`panes:${paneKey}`) !== value)
      savePreference(`panes:${paneKey}`, value);
  }, [paneKey, browserOpen, consoleOpen, apiMapOpen, filesOpen, todosOpen]);
}
