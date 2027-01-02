import type { MutableRefObject, PointerEvent as ReactPointerEvent } from "react";
import { toast } from "../components/Toast";
import type { MessageKey } from "./i18n";
import { dragOut } from "./platform";

type TFn = (key: MessageKey, params?: Record<string, string | number>) => string;

const DRAG_START_THRESHOLD_PX = 8;

let activeCleanup: (() => void) | null = null;

/**
 * Start a pointer-driven native OS file drag-out gesture (`pointerdown` -> `pointermove >= 8px`).
 * Unlike HTML5 `draggable="true"`, this never conflicts with marquee box selection, never triggers
 * broken WebView2 webpage-image ghosts, and leaves single-click & double-click 100% intact.
 */
export function beginPointerFileDrag(
  e: ReactPointerEvent,
  getIds: () => string[],
  opts: {
    t: TFn;
    suppressClickRef?: MutableRefObject<boolean>;
    thresholdPx?: number;
  },
): void {
  if (e.button !== 0) return;

  activeCleanup?.();
  activeCleanup = null;

  const pointerId = e.pointerId;
  const startX = e.clientX;
  const startY = e.clientY;
  const threshold = opts.thresholdPx ?? DRAG_START_THRESHOLD_PX;
  let triggered = false;

  const stop = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onEnd);
    window.removeEventListener("pointercancel", onEnd);
    window.removeEventListener("blur", onEnd);
    if (activeCleanup === stop) activeCleanup = null;
  };

  const onMove = (ev: PointerEvent) => {
    if (triggered || ev.pointerId !== pointerId) return;
    // Left mouse button was released outside our listener window.
    if ((ev.buttons & 1) === 0) {
      stop();
      return;
    }
    if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < threshold) return;

    triggered = true;
    stop();

    const ids = getIds();
    if (ids.length === 0) return;

    if (opts.suppressClickRef) {
      opts.suppressClickRef.current = true;
      window.setTimeout(() => {
        if (opts.suppressClickRef) opts.suppressClickRef.current = false;
      }, 320);
    }

    void dragOut(ids)
      .then((started) => {
        if (!started) {
          toast(opts.t("batch.dragOutPreview", { n: ids.length }));
        }
      })
      .catch((err) => {
        toast(err instanceof Error ? err.message : String(err), "error");
      });
  };

  const onEnd = () => {
    stop();
  };

  activeCleanup = stop;
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onEnd);
  window.addEventListener("pointercancel", onEnd);
  window.addEventListener("blur", onEnd);
}
