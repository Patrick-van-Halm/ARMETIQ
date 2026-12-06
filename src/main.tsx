import { createRoot } from "react-dom/client";
import { App } from "./app";
import { Button } from "./components/ui/button";
import { ToastProvider } from "./components/ui/toast";
import { initializeTracePreference } from "./engine/run-trace";
import { loadDesktopPreferences } from "./settings/desktop-preferences";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root mount point.");
const app = createRoot(root);

void loadDesktopPreferences()
  .then(() => {
    initializeTracePreference();
    app.render(
      <ToastProvider>
        <App />
      </ToastProvider>,
    );
  })
  .catch((error: unknown) => {
    app.render(
      <main className="space-y-3 p-6">
        <h1 className="text-lg font-semibold">
          Could not load ARMETIQ settings
        </h1>
        <p role="alert">{String(error)}</p>
        <Button onClick={() => location.reload()}>Try again</Button>
      </main>,
    );
  });
