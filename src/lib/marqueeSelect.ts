export type MarqueeMode = "replace" | "add" | "subtract";
export type PointerDragAction = "drag_out" | "marquee";

export interface BoxRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ModifierKeys {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

export interface PointerDragIntent {
  /** Whether the pointer went down on a media tile (vs. empty space, gutter, or date header). */
  onTile: boolean;
  /** Whether Quick-Select ("批量勾选") mode is currently active. */
  quickSelect: boolean;
  /** Modifier keys held on pointerdown. */
  keys: ModifierKeys;
}

/**
 * Unambiguous, conflict-free arbitration between OS file drag-out and marquee box selection:
 * - Dragging from any empty space (page margins, tile gaps, date header background) -> **marquee**
 * - Dragging while Quick-Select is active or holding `Ctrl` / `Cmd` / `Shift` / `Alt` -> **marquee**
 * - Plain dragging directly on any photo tile in normal mode -> **OS file drag-out**
 */
export function resolvePointerDragAction({ onTile, quickSelect, keys }: PointerDragIntent): PointerDragAction {
  if (!onTile) return "marquee";
  if (quickSelect || keys.shiftKey || keys.ctrlKey || keys.metaKey || keys.altKey) {
    return "marquee";
  }
  return "drag_out";
}

/**
 * Compute the ordered file IDs handed to native OS drag-out when grabbing `tileId`:
 * - If `tileId` is already selected, drag all selected items (with `tileId` first as the preview icon).
 * - Otherwise, drag `tileId` alone immediately without needing a prior selection click.
 */
export function resolveDragOutIds(tileId: string, selectedIds: readonly string[]): string[] {
  if (selectedIds.includes(tileId)) {
    return [tileId, ...selectedIds.filter((id) => id !== tileId)];
  }
  return [tileId];
}

/**
 * Determine marquee selection mode from keyboard modifiers:
 * - `Shift` / `Ctrl` / `Cmd`: cumulative additive selection (keep existing + add box hits)
 * - `Alt` (alone): subtractive selection (keep existing minus box hits)
 * - None: replace selection with box hits
 */
export function marqueeModeFromEvent(keys: ModifierKeys): MarqueeMode {
  if (keys.altKey && !keys.shiftKey && !keys.ctrlKey && !keys.metaKey) {
    return "subtract";
  }
  if (keys.shiftKey || keys.ctrlKey || keys.metaKey) {
    return "add";
  }
  return "replace";
}

/**
 * Upgrade the active marquee mode if the user presses a modifier mid-drag, while locking
 * a modifier-initiated drag so lifting `Ctrl`/`Shift` slightly before mouse-up never wipes
 * the accumulated selection.
 */
export function resolveActiveMarqueeMode(lockedMode: MarqueeMode, currentKeys: ModifierKeys): MarqueeMode {
  const current = marqueeModeFromEvent(currentKeys);
  return current !== "replace" ? current : lockedMode;
}

export function rectsIntersect(a: BoxRect, b: BoxRect): boolean {
  return a.right >= b.left && a.left <= b.right && a.bottom >= b.top && a.top <= b.bottom;
}

export function computeMarqueeSelection(
  baseSelected: ReadonlySet<string>,
  hitIds: ReadonlySet<string>,
  mode: MarqueeMode,
): string[] {
  if (mode === "replace") {
    return [...hitIds];
  }
  if (mode === "add") {
    const out = new Set(baseSelected);
    for (const id of hitIds) out.add(id);
    return [...out];
  }
  const out: string[] = [];
  for (const id of baseSelected) {
    if (!hitIds.has(id)) out.push(id);
  }
  return out;
}

/** Compute smooth per-frame scroll delta when dragging near the top or bottom edge of a scroll container. */
export function computeAutoScrollDelta(
  clientY: number,
  containerTop: number,
  containerBottom: number,
  edgePx = 48,
  maxSpeed = 18,
): number {
  if (clientY < containerTop + edgePx) {
    const depth = Math.min(1, (containerTop + edgePx - clientY) / edgePx);
    return -Math.max(2, Math.round(depth * depth * maxSpeed));
  }
  if (clientY > containerBottom - edgePx) {
    const depth = Math.min(1, (clientY - (containerBottom - edgePx)) / edgePx);
    return Math.max(2, Math.round(depth * depth * maxSpeed));
  }
  return 0;
}
