import assert from "node:assert/strict";
import test from "node:test";
import {
  computeAutoScrollDelta,
  computeMarqueeSelection,
  marqueeModeFromEvent,
  rectsIntersect,
  resolveActiveMarqueeMode,
  resolveDragOutIds,
  resolvePointerDragAction,
} from "./marqueeSelect.ts";

const NONE = { shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };

test("marquee modifiers resolve replace, cumulative add, and alt subtract cleanly", () => {
  assert.equal(marqueeModeFromEvent(NONE), "replace");
  assert.equal(marqueeModeFromEvent({ ...NONE, ctrlKey: true }), "add");
  assert.equal(marqueeModeFromEvent({ ...NONE, metaKey: true }), "add");
  assert.equal(marqueeModeFromEvent({ ...NONE, shiftKey: true }), "add");
  assert.equal(marqueeModeFromEvent({ ...NONE, altKey: true }), "subtract");
  // Ctrl+Alt or Shift+Alt stays additive rather than accidentally subtracting.
  assert.equal(marqueeModeFromEvent({ ...NONE, ctrlKey: true, altKey: true }), "add");
});

test("cumulative marquee supports multi-pass accumulation and survives early modifier release", () => {
  // Pass 1: plain drag selects a, b
  const pass1 = computeMarqueeSelection(new Set(), new Set(["a", "b"]), "replace");
  assert.deepEqual(pass1, ["a", "b"]);

  // Pass 2: hold Ctrl/Shift and drag over c, d -> accumulates a, b, c, d
  const pass2 = computeMarqueeSelection(new Set(pass1), new Set(["c", "d"]), "add");
  assert.deepEqual(pass2, ["a", "b", "c", "d"]);

  // Pass 3: hold Ctrl/Shift and drag over b, e -> deduplicates cleanly
  const pass3 = computeMarqueeSelection(new Set(pass2), new Set(["b", "e"]), "add");
  assert.deepEqual(pass3, ["a", "b", "c", "d", "e"]);

  // Pass 4: hold Alt and drag over b, d -> subtracts cleanly
  const pass4 = computeMarqueeSelection(new Set(pass3), new Set(["b", "d"]), "subtract");
  assert.deepEqual(pass4, ["a", "c", "e"]);

  // Releasing Ctrl slightly before mouse-up stays locked in "add" mode
  assert.equal(resolveActiveMarqueeMode("add", NONE), "add");
  // Pressing Ctrl mid-drag upgrades a plain drag into "add" mode
  assert.equal(resolveActiveMarqueeMode("replace", { ...NONE, ctrlKey: true }), "add");
});

test("rect intersection and auto-scroll edge zones behave smoothly", () => {
  assert.equal(
    rectsIntersect({ left: 0, top: 0, right: 100, bottom: 100 }, { left: 90, top: 90, right: 150, bottom: 150 }),
    true,
  );
  assert.equal(
    rectsIntersect({ left: 0, top: 0, right: 50, bottom: 50 }, { left: 60, top: 0, right: 100, bottom: 50 }),
    false,
  );
  assert.equal(computeAutoScrollDelta(300, 100, 600), 0);
  assert.ok(computeAutoScrollDelta(110, 100, 600) < 0);
  assert.ok(computeAutoScrollDelta(590, 100, 600) > 0);
});

test("pointer drag arbitration cleanly separates OS file drag-out from marquee selection", () => {
  // Empty gutter / gap / header always starts marquee selection
  assert.equal(resolvePointerDragAction({ onTile: false, quickSelect: false, keys: NONE }), "marquee");
  assert.equal(resolvePointerDragAction({ onTile: false, quickSelect: true, keys: NONE }), "marquee");

  // Plain drag directly on any photo tile in normal mode starts native OS file drag-out
  assert.equal(resolvePointerDragAction({ onTile: true, quickSelect: false, keys: NONE }), "drag_out");

  // Holding any selection modifier or enabling Quick-Select starts marquee even over photo tiles
  assert.equal(resolvePointerDragAction({ onTile: true, quickSelect: true, keys: NONE }), "marquee");
  assert.equal(resolvePointerDragAction({ onTile: true, quickSelect: false, keys: { ...NONE, shiftKey: true } }), "marquee");
  assert.equal(resolvePointerDragAction({ onTile: true, quickSelect: false, keys: { ...NONE, ctrlKey: true } }), "marquee");
  assert.equal(resolvePointerDragAction({ onTile: true, quickSelect: false, keys: { ...NONE, altKey: true } }), "marquee");

  // Dragging a selected tile drags the entire selection with the grabbed tile first (as thumbnail preview)
  assert.deepEqual(resolveDragOutIds("b", ["a", "b", "c"]), ["b", "a", "c"]);
  // Dragging an unselected tile drags that single file directly
  assert.deepEqual(resolveDragOutIds("x", ["a", "b"]), ["x"]);
});
