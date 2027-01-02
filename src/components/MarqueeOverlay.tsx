import { type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import {
  type BoxRect,
  computeAutoScrollDelta,
  computeMarqueeSelection,
  type MarqueeMode,
  marqueeModeFromEvent,
  rectsIntersect,
  resolveActiveMarqueeMode,
} from "../lib/marqueeSelect";
import { cx } from "./ui";

export interface MarqueeVisual {
  left: number;
  top: number;
  width: number;
  height: number;
  mode: MarqueeMode;
}

interface UseMarqueeSelectOptions {
  /** Scrollable container element (must have CSS `position: relative`). */
  scrollRef: RefObject<HTMLElement | null>;
  /** Optional inner scope element containing the selectable tiles (defaults to `scrollRef`). */
  scopeRef?: RefObject<HTMLElement | null>;
  /** Data attribute storing each item's ID, e.g. `"data-media-id"`, `"data-sighting-id"`, `"data-trash-id"`. */
  itemAttr: string;
  /** Returns current selected IDs when a drag starts. */
  getSelected: () => readonly string[];
  /** Called live during dragging whenever the selection changes. */
  onChangeSelection: (ids: string[]) => void;
  /** Optional guard; return `false` to skip marquee for this `pointerdown`. */
  shouldStart?: (e: ReactPointerEvent) => boolean;
}

const DRAG_THRESHOLD_PX = 6;

/**
 * Reusable drag-box (marquee) selection hook supporting:
 * - Starting drags directly over photo tiles without breaking single/double clicks
 * - Cumulative multi-box selection with `Ctrl` / `Cmd` / `Shift` (and subtraction with `Alt`)
 * - Smooth edge auto-scrolling when dragging past the top/bottom of the viewport
 * - Virtualized lists (caches each rendered tile's scroll-space rect during the drag so items
 *   scrolled out of the DOM stay accurately selected and can still be unselected if the box shrinks)
 */
export function useMarqueeSelect({
  scrollRef,
  scopeRef,
  itemAttr,
  getSelected,
  onChangeSelection,
  shouldStart,
}: UseMarqueeSelectOptions) {
  const [marquee, setMarquee] = useState<MarqueeVisual | null>(null);
  const suppressClickRef = useRef(false);

  const optsRef = useRef({ getSelected, onChangeSelection, shouldStart, itemAttr });
  optsRef.current = { getSelected, onChangeSelection, shouldStart, itemAttr };

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    clientX: number;
    clientY: number;
    active: boolean;
    lockedMode: MarqueeMode;
    lastKeys: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean };
    baseSelected: Set<string>;
    /** Cached scroll-space bounds of every tile observed during this drag (for virtualized grids). */
    seenRects: Map<string, BoxRect>;
    rafId: number | null;
    lastKey: string;
  } | null>(null);

  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const updateDrag = useCallback(() => {
    const d = dragRef.current;
    const el = scrollRef.current;
    if (!d || !el) return;

    const cRect = el.getBoundingClientRect();
    const curX = Math.max(0, Math.min(el.scrollWidth, d.clientX - cRect.left + el.scrollLeft));
    const curY = Math.max(0, Math.min(el.scrollHeight, d.clientY - cRect.top + el.scrollTop));

    if (!d.active) {
      if (Math.hypot(curX - d.startX, curY - d.startY) < DRAG_THRESHOLD_PX) return;
      d.active = true;
    }

    const mode = resolveActiveMarqueeMode(d.lockedMode, d.lastKeys);
    if (mode !== "replace") {
      // Lock once upgraded mid-drag so releasing the modifier right before mouse-up keeps the accumulation.
      d.lockedMode = mode;
    }

    const boxRect: BoxRect = {
      left: Math.min(d.startX, curX),
      top: Math.min(d.startY, curY),
      right: Math.max(d.startX, curX),
      bottom: Math.max(d.startY, curY),
    };

    setMarquee({
      left: boxRect.left,
      top: boxRect.top,
      width: boxRect.right - boxRect.left,
      height: boxRect.bottom - boxRect.top,
      mode,
    });

    const scope = scopeRef?.current ?? el;
    const attr = optsRef.current.itemAttr;
    scope.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((node) => {
      const id = node.getAttribute(attr);
      if (!id) return;
      const r = node.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      d.seenRects.set(id, {
        left: r.left - cRect.left + el.scrollLeft,
        top: r.top - cRect.top + el.scrollTop,
        right: r.right - cRect.left + el.scrollLeft,
        bottom: r.bottom - cRect.top + el.scrollTop,
      });
    });

    const hitIds = new Set<string>();
    for (const [id, rect] of d.seenRects) {
      if (rectsIntersect(rect, boxRect)) {
        hitIds.add(id);
      }
    }

    const next = computeMarqueeSelection(d.baseSelected, hitIds, mode);
    const key = next.join("\0");
    if (key !== d.lastKey) {
      d.lastKey = key;
      optsRef.current.onChangeSelection(next);
    }
  }, [scrollRef, scopeRef]);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-marquee-ignore], input, textarea, select, [contenteditable]")) return;
      if (optsRef.current.shouldStart && !optsRef.current.shouldStart(e)) return;

      const el = scrollRef.current;
      if (!el) return;
      // Ignore clicks on the native vertical/horizontal scrollbar tracks.
      const cRect = el.getBoundingClientRect();
      if (e.clientX > cRect.left + el.clientWidth || e.clientY > cRect.top + el.clientHeight) return;

      cleanupRef.current?.();

      const startX = e.clientX - cRect.left + el.scrollLeft;
      const startY = e.clientY - cRect.top + el.scrollTop;
      const initialKeys = {
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
      };
      const base = new Set(optsRef.current.getSelected());

      dragRef.current = {
        pointerId: e.pointerId,
        startX,
        startY,
        clientX: e.clientX,
        clientY: e.clientY,
        active: false,
        lockedMode: marqueeModeFromEvent(initialKeys),
        lastKeys: initialKeys,
        baseSelected: base,
        seenRects: new Map(),
        rafId: null,
        lastKey: [...base].join("\0"),
      };

      const stepAutoScroll = () => {
        const d = dragRef.current;
        const container = scrollRef.current;
        if (!d || !container) return;
        if (d.active) {
          const rect = container.getBoundingClientRect();
          const delta = computeAutoScrollDelta(d.clientY, rect.top, rect.bottom);
          if (delta !== 0) {
            const prev = container.scrollTop;
            container.scrollTop += delta;
            if (container.scrollTop !== prev) {
              updateDrag();
            }
          }
        }
        d.rafId = requestAnimationFrame(stepAutoScroll);
      };

      const onMove = (ev: PointerEvent) => {
        const d = dragRef.current;
        if (!d || ev.pointerId !== d.pointerId) return;
        d.clientX = ev.clientX;
        d.clientY = ev.clientY;
        d.lastKeys = {
          shiftKey: ev.shiftKey,
          ctrlKey: ev.ctrlKey,
          metaKey: ev.metaKey,
          altKey: ev.altKey,
        };
        const wasActive = d.active;
        updateDrag();
        if (!wasActive && d.active && d.rafId === null) {
          d.rafId = requestAnimationFrame(stepAutoScroll);
        }
      };

      const onKeyChange = (ev: KeyboardEvent) => {
        const d = dragRef.current;
        if (!d || !d.active) return;
        d.lastKeys = {
          shiftKey: ev.shiftKey,
          ctrlKey: ev.ctrlKey,
          metaKey: ev.metaKey,
          altKey: ev.altKey,
        };
        updateDrag();
      };

      const finish = (swallowTrailingClick: boolean) => {
        const d = dragRef.current;
        dragRef.current = null;
        if (d?.rafId != null) cancelAnimationFrame(d.rafId);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKeyChange);
        window.removeEventListener("keyup", onKeyChange);
        window.removeEventListener("blur", onCancel);
        cleanupRef.current = null;
        setMarquee(null);

        if (swallowTrailingClick && d?.active) {
          suppressClickRef.current = true;
          const swallow = (ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
          };
          window.addEventListener("click", swallow, true);
          setTimeout(() => {
            suppressClickRef.current = false;
            window.removeEventListener("click", swallow, true);
          }, 0);
        }
      };

      const onUp = (ev: PointerEvent) => {
        if (dragRef.current && ev.pointerId !== dragRef.current.pointerId) return;
        finish(true);
      };

      const onCancel = () => finish(false);

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKeyChange);
      window.addEventListener("keyup", onKeyChange);
      window.addEventListener("blur", onCancel);
      cleanupRef.current = () => finish(false);
    },
    [scrollRef, updateDrag],
  );

  return {
    marquee,
    onPointerDown,
    suppressClickRef,
  };
}

/** Visual selection box rendered inside a `position: relative` scroll container. */
export function MarqueeOverlay({ box }: { box: MarqueeVisual | null }) {
  if (!box) return null;
  const isSubtract = box.mode === "subtract";
  const isAdd = box.mode === "add";
  return (
    <div
      aria-hidden
      className={cx(
        "pointer-events-none absolute z-30 rounded-[4px] border-[1.5px]",
        isSubtract
          ? "border-dashed border-danger bg-danger/12"
          : "border-accent bg-accent/15",
      )}
      style={{
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
      }}
    >
      {(isAdd || isSubtract) && box.width >= 26 && box.height >= 26 && (
        <span
          className={cx(
            "absolute right-1 top-1 flex size-4 items-center justify-center rounded-full text-[11px] font-bold leading-none text-white shadow-sm",
            isSubtract ? "bg-danger" : "bg-accent-strong",
          )}
        >
          {isSubtract ? "−" : "+"}
        </span>
      )}
    </div>
  );
}
