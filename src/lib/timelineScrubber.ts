export interface MonthAnchor {
  label: string;
  year: number;
  month: number;
  rowIndex: number;
  offsetPx: number;
}

export interface ScrubberMark {
  key: string;
  year: number;
  month: number;
  label: string;
  y: number;
  ratio: number;
  rowIndex: number;
  offsetPx: number;
}

export interface ScrubberLayout {
  padTop: number;
  padBottom: number;
  usable: number;
  dots: ScrubberMark[];
  years: ScrubberMark[];
}

export const SCRUBBER_PAD_Y = 20;
const MIN_DOT_GAP = 6;
const MIN_YEAR_GAP = 22;

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function formatYearMonth(year: number, month: number): string {
  return `${year} / ${String(month).padStart(2, "0")}`;
}

export function computeScrubberLayout(
  anchors: MonthAnchor[],
  totalHeight: number,
  trackHeight: number,
  padTop = SCRUBBER_PAD_Y,
  padBottom = SCRUBBER_PAD_Y,
): ScrubberLayout {
  const usable = Math.max(1, trackHeight - padTop - padBottom);
  const denom = totalHeight > 0 ? totalHeight : 1;
  const dots: ScrubberMark[] = [];
  const years: ScrubberMark[] = [];

  let lastDotY = -Infinity;
  let lastYearY = -Infinity;
  let seenYear: number | null = null;

  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i]!;
    const ratio =
      totalHeight > 0
        ? clamp01(a.offsetPx / denom)
        : anchors.length > 1
          ? i / (anchors.length - 1)
          : 0;
    const y = padTop + ratio * usable;
    const mark: ScrubberMark = {
      key: `${a.year}-${a.month}-${a.rowIndex}`,
      year: a.year,
      month: a.month,
      label: formatYearMonth(a.year, a.month),
      y,
      ratio,
      rowIndex: a.rowIndex,
      offsetPx: a.offsetPx,
    };

    if (y - lastDotY >= MIN_DOT_GAP) {
      dots.push(mark);
      lastDotY = y;
    }

    if (seenYear !== a.year) {
      seenYear = a.year;
      if (y - lastYearY >= MIN_YEAR_GAP) {
        years.push(mark);
        lastYearY = y;
      }
    }
  }

  return { padTop, padBottom, usable, dots, years };
}

export function scrollToTrackY(
  scrollTop: number,
  maxScroll: number,
  trackHeight: number,
  padTop = SCRUBBER_PAD_Y,
  padBottom = SCRUBBER_PAD_Y,
): number {
  const usable = Math.max(1, trackHeight - padTop - padBottom);
  const ratio = maxScroll > 0 ? clamp01(scrollTop / maxScroll) : 0;
  return padTop + ratio * usable;
}

export function trackYToScrollTop(
  pointerY: number,
  maxScroll: number,
  trackHeight: number,
  padTop = SCRUBBER_PAD_Y,
  padBottom = SCRUBBER_PAD_Y,
): number {
  const usable = Math.max(1, trackHeight - padTop - padBottom);
  const ratio = clamp01((pointerY - padTop) / usable);
  return ratio * Math.max(0, maxScroll);
}

/** Find the month anchor corresponding to `pointerY` along the scrubber track. */
export function anchorAtTrackY(
  anchors: MonthAnchor[],
  totalHeight: number,
  trackHeight: number,
  pointerY: number,
  padTop = SCRUBBER_PAD_Y,
  padBottom = SCRUBBER_PAD_Y,
): { anchor: MonthAnchor; label: string; y: number; ratio: number } | null {
  if (anchors.length === 0) return null;
  const usable = Math.max(1, trackHeight - padTop - padBottom);
  const ratio = clamp01((pointerY - padTop) / usable);
  const y = padTop + ratio * usable;

  if (totalHeight <= 0) {
    const idx = Math.min(anchors.length - 1, Math.round(ratio * (anchors.length - 1)));
    const anchor = anchors[idx]!;
    return { anchor, label: formatYearMonth(anchor.year, anchor.month), y, ratio };
  }

  const docY = ratio * totalHeight;
  let lo = 0;
  let hi = anchors.length - 1;
  let hit = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (anchors[mid]!.offsetPx <= docY) {
      hit = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const anchor = anchors[hit]!;
  return { anchor, label: formatYearMonth(anchor.year, anchor.month), y, ratio };
}
