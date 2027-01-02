import { memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  anchorAtTrackY,
  computeScrubberLayout,
  type MonthAnchor,
  SCRUBBER_PAD_Y,
  scrollToTrackY,
  trackYToScrollTop,
} from "../lib/timelineScrubber";
import { cx } from "./ui";

interface TimelineScrubberProps {
  anchors: MonthAnchor[];
  totalHeight: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  onJumpToRow: (rowIndex: number) => void;
}

/**
 * Right-edge interactive timeline scrubber inspired by Google Photos / Immich:
 * - Proportional vertical dot track + year markers
 * - Current scroll-position horizontal accent line & slim edge thumb (0 React re-renders on scroll)
 * - Hover & drag preview accent line with floating `YYYY / MM` pill
 * - Smooth click-to-jump and continuous drag scrubbing
 */
export const TimelineScrubber = memo(function TimelineScrubber({
  anchors,
  totalHeight,
  scrollRef,
  onJumpToRow,
}: TimelineScrubberProps) {
  const railRef = useRef<HTMLDivElement>(null);
  const currentIndicatorRef = useRef<HTMLDivElement>(null);
  const [trackHeight, setTrackHeight] = useState(600);
  const [hoverState, setHoverState] = useState<{ y: number; label: string } | null>(null);
  const [dragging, setDragging] = useState(false);

  const dragRef = useRef<{ pointerId: number; startY: number; moved: boolean } | null>(null);
  const rafRef = useRef(0);

  // Observe rail height so proportional dot & year positions stay exact on resize.
  useEffect(() => {
    const el = railRef.current;
    if (!el) return;
    const update = () => {
      const h = el.clientHeight;
      if (h > 40) setTrackHeight(h);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(
    () => computeScrubberLayout(anchors, totalHeight, trackHeight, SCRUBBER_PAD_Y, SCRUBBER_PAD_Y),
    [anchors, totalHeight, trackHeight],
  );

  // Sync current scroll-position line directly via transform (no React re-render during wheel scrolling).
  const syncCurrentIndicator = useCallback(() => {
    const scrollEl = scrollRef.current;
    const indEl = currentIndicatorRef.current;
    if (!scrollEl || !indEl) return;
    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    const y = scrollToTrackY(scrollEl.scrollTop, maxScroll, trackHeight, SCRUBBER_PAD_Y, SCRUBBER_PAD_Y);
    indEl.style.transform = `translate3d(0, ${y}px, 0)`;
    indEl.style.opacity = maxScroll > 20 ? "1" : "0";
  }, [scrollRef, trackHeight]);

  useEffect(() => {
    syncCurrentIndicator();
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    const onScroll = () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(syncCurrentIndicator);
    };
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(rafRef.current);
      scrollEl.removeEventListener("scroll", onScroll);
    };
  }, [scrollRef, syncCurrentIndicator, totalHeight]);

  const scrubToClientY = useCallback(
    (clientY: number, scroll: boolean) => {
      const rail = railRef.current;
      const scrollEl = scrollRef.current;
      if (!rail) return null;
      const rect = rail.getBoundingClientRect();
      const localY = clientY - rect.top;
      const hit = anchorAtTrackY(anchors, totalHeight, rect.height, localY, SCRUBBER_PAD_Y, SCRUBBER_PAD_Y);
      if (hit) {
        setHoverState({ y: hit.y, label: hit.label });
      }
      if (scroll && scrollEl) {
        const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
        if (maxScroll > 0) {
          scrollEl.scrollTop = trackYToScrollTop(localY, maxScroll, rect.height, SCRUBBER_PAD_Y, SCRUBBER_PAD_Y);
          syncCurrentIndicator();
        }
      }
      return hit;
    },
    [anchors, totalHeight, scrollRef, syncCurrentIndicator],
  );

  return (
    <div
      ref={railRef}
      role="slider"
      aria-label="Timeline scrubber"
      aria-orientation="vertical"
      tabIndex={-1}
      className={cx(
        "absolute inset-y-0 right-0 z-30 w-16 select-none touch-none",
        dragging ? "cursor-ns-resize" : "cursor-pointer",
      )}
      onPointerEnter={(e) => {
        if (!dragRef.current) scrubToClientY(e.clientY, false);
      }}
      onPointerMove={(e) => {
        const d = dragRef.current;
        if (d) {
          if (!d.moved && Math.abs(e.clientY - d.startY) >= 3) d.moved = true;
          scrubToClientY(e.clientY, true);
        } else {
          scrubToClientY(e.clientY, false);
        }
      }}
      onPointerLeave={() => {
        if (!dragRef.current) setHoverState(null);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = { pointerId: e.pointerId, startY: e.clientY, moved: false };
        setDragging(true);

        // If user clicked directly on a year marker, align that year's section header to the top;
        // otherwise scrub directly to the clicked vertical coordinate.
        const yearRowAttr = (e.target as HTMLElement).closest<HTMLElement>("[data-year-row]")?.dataset.yearRow;
        if (yearRowAttr !== undefined) {
          scrubToClientY(e.clientY, false);
          onJumpToRow(Number(yearRowAttr));
        } else {
          scrubToClientY(e.clientY, true);
        }
      }}
      onPointerUp={(e) => {
        if (!dragRef.current) return;
        dragRef.current = null;
        setDragging(false);
        const rail = railRef.current;
        if (rail) {
          const r = rail.getBoundingClientRect();
          const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
          if (!inside) setHoverState(null);
        }
      }}
      onPointerCancel={() => {
        dragRef.current = null;
        setDragging(false);
        setHoverState(null);
      }}
    >
      {/* Proportional vertical dot column along the far right edge */}
      {layout.dots.map((dot) => (
        <span
          key={dot.key}
          className="pointer-events-none absolute right-[13px] size-[3px] -translate-y-1/2 rounded-full bg-fg-3/50"
          style={{ top: dot.y }}
        />
      ))}

      {/* Year labels layered cleanly above the indicator tick so digits are never crossed out */}
      {layout.years.map((yr) => (
        <span
          key={yr.key}
          data-year-row={yr.rowIndex}
          className={cx(
            "tabular absolute right-[10px] z-20 -translate-y-1/2 rounded bg-bg/90 px-1 py-0.5 text-[11.5px] font-medium leading-none tracking-tight text-fg/85 backdrop-blur-[2px] transition-colors hover:text-accent",
          )}
          style={{ top: yr.y }}
        >
          {yr.year}
        </span>
      ))}

      {/* Current scroll-position right-edge accent thumb (never strikes through year digits) */}
      <div
        ref={currentIndicatorRef}
        className={cx(
          "pointer-events-none absolute left-0 right-0 top-0 z-10 transition-opacity duration-150",
          dragging && "!opacity-0",
        )}
        style={{ willChange: "transform" }}
      >
        {/* Subtle short tick on the far right track */}
        <div className="absolute right-[2px] top-0 h-[2px] w-2.5 -translate-y-1/2 rounded-full bg-accent/85" />
        {/* Slim vertical edge scrollbar pill */}
        <div className="absolute right-[2px] top-0 h-4 w-[4px] -translate-y-1/2 rounded-full bg-accent/80 shadow-xs" />
      </div>

      {/* Hover / Active Scrub Indicator: floating `YYYY / MM` pill + extended accent pointer line */}
      {hoverState && (
        <div
          className="pointer-events-none absolute left-0 right-0 top-0 z-20"
          style={{ transform: `translate3d(0, ${hoverState.y}px, 0)` }}
        >
          {/* Floating date badge directly above the accent line (flips below near top edge) */}
          <div
            className={cx(
              "tabular absolute right-[24px] whitespace-nowrap rounded-lg border border-line bg-bg/95 px-2.5 py-1 text-[13px] font-medium leading-none text-fg shadow-pop",
              hoverState.y < 40 ? "top-[6px]" : "bottom-[6px]",
              dragging && "border-accent/50",
            )}
          >
            {hoverState.label}
          </div>
          {/* Extended coral/accent horizontal pointer line reaching the right edge */}
          <div className="absolute right-0 top-0 h-[1.5px] w-[118px] -translate-y-1/2 bg-accent" />
          {/* Active edge pill when actively dragging */}
          {dragging && (
            <div className="absolute right-[2px] top-0 h-5 w-[5px] -translate-y-1/2 rounded-full bg-accent shadow-sm" />
          )}
        </div>
      )}
    </div>
  );
});
