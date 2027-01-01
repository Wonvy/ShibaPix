import "@fontsource-variable/inter";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { api } from "./lib/api";
import "./styles.css";

// Persist unhandled frontend errors & promise rejections into ShibaPix's local log file.
window.addEventListener("error", (event) => {
  const detail = event.error instanceof Error
    ? `${event.error.name}: ${event.error.message}\n${event.error.stack ?? ""}`
    : `${event.message} (${event.filename}:${event.lineno}:${event.colno})`;
  void api.writeLog("error", "window", detail).catch(() => {});
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  const detail = reason instanceof Error
    ? `${reason.name}: ${reason.message}\n${reason.stack ?? ""}`
    : String(reason);
  void api.writeLog("error", "promise", detail).catch(() => {});
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
