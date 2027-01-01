import "@fontsource-variable/inter";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { api } from "./lib/api";
import "./styles.css";

const EDITABLE_SELECTOR =
  'input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, [contenteditable=""], [contenteditable="true"]';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  const el = target instanceof Element ? target : target.parentElement;
  return Boolean(el?.closest(EDITABLE_SELECTOR));
}

// Disable all native browser/WebView context menus; custom Radix ContextMenus handle their own triggers first.
window.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

// Prevent accidental browser text selection on non-input UI elements (drag, double-click, Shift+Click, Ctrl+A).
document.addEventListener("selectstart", (event) => {
  if (!isEditableTarget(event.target)) {
    event.preventDefault();
  }
});

window.addEventListener("keydown", (event) => {
  if (
    !event.defaultPrevented &&
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    event.key.toLowerCase() === "a" &&
    !isEditableTarget(event.target)
  ) {
    event.preventDefault();
  }
});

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
