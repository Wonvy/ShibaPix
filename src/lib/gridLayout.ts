import type { GridAspect } from "./store";

export const GRID_GAP = 5;

/** Tighten card gaps when zoomed out to very small tiles so dense grids remain crisp. */
export function gridGapForSize(targetSize: number): number {
  if (targetSize <= 64) return 2;
  if (targetSize <= 104) return 3;
  return GRID_GAP;
}

export const GRID_ASPECT_RATIOS: Record<GridAspect, number> = {
  "1:1": 1,
  "4:3": 4 / 3,
  "3:2": 3 / 2,
  "3:4": 3 / 4,
  "16:9": 16 / 9,
};

export interface SizedItem {
  width: number;
  height: number;
}

export interface PlacedCard<T> {
  item: T;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MasonryLayout<T> {
  cards: PlacedCard<T>[];
  height: number;
  maxCardHeight: number;
  cols: number;
  colWidth: number;
}

/**
 * Uniform-width grid cell dimensions for a chosen card aspect ratio.
 */
export function computeUniformGridCell(
  availWidth: number,
  targetSize: number,
  aspect: GridAspect,
  gap = GRID_GAP,
): { cols: number; cellW: number; cellH: number } {
  const safeW = Math.max(240, availWidth);
  const cols = Math.max(2, Math.floor((safeW + gap) / (targetSize + gap)));
  const cellW = Math.max(32, Math.floor((safeW - gap * (cols - 1)) / cols));
  const ratio = GRID_ASPECT_RATIOS[aspect] ?? 1;
  const cellH = Math.max(28, Math.round(cellW / ratio));
  return { cols, cellW, cellH };
}

/**
 * Greedy shortest-column masonry layout where each card's height adapts to its natural aspect ratio.
 * Because each step places into the current minimum-height column, resulting `cards[i].y` values
 * are guaranteed monotonically non-decreasing, enabling O(log N + K) viewport windowing.
 */
export function computeMasonryLayout<T extends SizedItem>(
  items: T[],
  availWidth: number,
  targetSize: number,
  gap = GRID_GAP,
): MasonryLayout<T> {
  const safeW = Math.max(240, availWidth);
  const cols = Math.max(2, Math.floor((safeW + gap) / (targetSize + gap)));
  const colWidth = Math.max(36, Math.floor((safeW - gap * (cols - 1)) / cols));
  const colHeights = new Array<number>(cols).fill(0);
  const cards: PlacedCard<T>[] = new Array(items.length);
  let maxCardHeight = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    let bestCol = 0;
    let bestY = colHeights[0]!;
    for (let c = 1; c < cols; c++) {
      if (colHeights[c]! < bestY) {
        bestY = colHeights[c]!;
        bestCol = c;
      }
    }
    // Clamp extreme panoramas / ultra-tall scrolling screenshots so cards remain scannable,
    // while preserving natural phone screenshots (9:19.5 ≈ 0.46) and cinema frames (21:9 ≈ 2.33).
    const ar =
      item.width > 0 && item.height > 0
        ? Math.max(0.42, Math.min(2.4, item.width / item.height))
        : 1;
    const height = Math.max(32, Math.round(colWidth / ar));
    cards[i] = {
      item,
      x: bestCol * (colWidth + gap),
      y: bestY,
      width: colWidth,
      height,
    };
    colHeights[bestCol] = bestY + height + gap;
    if (height > maxCardHeight) maxCardHeight = height;
  }

  let totalHeight = 0;
  for (let c = 0; c < cols; c++) {
    if (colHeights[c]! > totalHeight) totalHeight = colHeights[c]!;
  }
  return { cards, height: totalHeight, maxCardHeight, cols, colWidth };
}

/**
 * Returns only the cards overlapping [viewTop, viewBottom] in O(log N + K) time.
 */
export function visibleMasonryCards<T>(
  layout: MasonryLayout<T>,
  viewTop: number,
  viewBottom: number,
): PlacedCard<T>[] {
  const { cards, maxCardHeight } = layout;
  if (cards.length <= 60) return cards;

  const minY = viewTop - maxCardHeight;
  let lo = 0;
  let hi = cards.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cards[mid]!.y < minY) lo = mid + 1;
    else hi = mid;
  }

  const out: PlacedCard<T>[] = [];
  for (let i = lo; i < cards.length; i++) {
    const c = cards[i]!;
    if (c.y > viewBottom) break;
    if (c.y + c.height >= viewTop) out.push(c);
  }
  return out;
}
