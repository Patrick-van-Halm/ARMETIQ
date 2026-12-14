import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useLayoutEffect } from "react";
import { toast } from "sonner";
import type { usePiWorkspace } from "../engine/use-pi-workspace";
import {
  hasUnsavedDesktopPreferences,
  retryDesktopPreferences,
  subscribeDesktopPreferences,
} from "../settings/desktop-preferences";
import type { TodoSelectionDetail } from "../todos/todo-capture";
import type { DesktopPage } from "../use-app-hotkeys";
import { activities, type Destination } from "./activity";
import { applyScale } from "./command-dialog";

export function useDesktopEvents(
  pi: ReturnType<typeof usePiWorkspace>,
  setPage: (page: DesktopPage) => void,
  showBrowser: () => void,
  append: (text: string) => void,
  capture: (detail: TodoSelectionDetail) => void,
  showChat: () => void,
) {
  function navigate(dest: Destination) {
    if (pi.state.session?.id !== dest.sessionId)
      void pi
        .openSavedSession(
          dest.sessionId,
          dest.root,
          dest.mainRoot,
          dest.stackName,
        )
        .then((error) => {
          if (error) toast.error(error);
        });
    showChat();
  }
  const receive = useEffectEvent((event: Event) => {
    switch (event.type) {
      case "armetiq:recover":
        setPage("recovery");
        break;
      case "armetiq:open-dev-url":
        showBrowser();
        break;
      case "armetiq:quote":
        if (event instanceof CustomEvent && typeof event.detail === "string") {
          if (!pi.state.session || pi.state.session.setup) {
            toast.info("Open a conversation before quoting output.");
            return;
          }
          append(
            event.detail
              .split("\n")
              .map((line: string) => "> " + line)
              .join("\n"),
          );
        }
        break;
      case "armetiq:todo-selection":
        if (
          event instanceof CustomEvent &&
          event.detail?.sessionId === pi.state.session?.id
        )
          capture(event.detail);
        break;
      case "armetiq:restart-session": {
        const { session, workspace } = pi.readState();
        if (!workspace || !session || session.setup || session.temporary) {
          toast.info("Open a saved conversation to restart it.");
          return;
        }
        void pi.closeSavedSession(workspace.root, session.id).then((error) => {
          if (error) toast.error(error);
          else void pi.startSession(session.id, workspace.root);
        });
      }
    }
  });
  const activation = useEffectEvent((id: string) => {
    const target = activities().find((item) => item.id === id)?.destination;
    if (target) navigate(target);
    else setPage("activity");
  });
  useLayoutEffect(() => {
    applyScale();
    const names = [
      "armetiq:recover",
      "armetiq:quote",
      "armetiq:open-dev-url",
      "armetiq:todo-selection",
      "armetiq:restart-session",
    ];
    for (const name of names) window.addEventListener(name, receive);
    return () => {
      for (const name of names) window.removeEventListener(name, receive);
    };
  }, []);
  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeDesktopPreferences(() => {
      applyScale();
      if (hasUnsavedDesktopPreferences())
        toast.error("Some preferences could not be saved.", {
          id: "preferences-failed",
          duration: Infinity,
          action: { label: "Retry", onClick: retryDesktopPreferences },
        });
      else toast.dismiss("preferences-failed");
    });
    const unlisten = listen<string>("open-notification", (event) => {
      if (active) activation(event.payload);
    });
    void unlisten.catch((error: unknown) =>
      console.error("Could not listen for notifications", error),
    );
    return () => {
      active = false;
      unsubscribe();
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, []);
  return navigate;
}
