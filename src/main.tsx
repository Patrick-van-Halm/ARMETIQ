import { createRoot } from "react-dom/client";
import { App } from "./app";
import { ToastProvider } from "./components/ui/toast";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root mount point.");
createRoot(root).render(
  <ToastProvider>
    <App />
  </ToastProvider>,
);
