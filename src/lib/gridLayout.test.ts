import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeMasonryLayout,
  computeUniformGridCell,
  GRID_GAP,
  gridGapForSize,
  visibleMasonryCards,
} from "./gridLayout.ts";

describe("gridLayout", () => {
  it("computes uniform grid cell dimensions for each aspect ratio", () => {
    const sq = computeUniformGridCell(1000, 200, "1:1");
    assert.equal(sq.cellW, sq.cellH);

    const landscape = computeUniformGridCell(1000, 200, "4:3");
    assert.ok(landscape.cellW > landscape.cellH);
    assert.equal(landscape.cellH, Math.round(landscape.cellW / (4 / 3)));

    const portrait = computeUniformGridCell(1000, 200, "3:4");
    assert.ok(portrait.cellH > portrait.cellW);
    assert.equal(portrait.cellH, Math.round(portrait.cellW / (3 / 4)));
  });

  it("adapts card height to photo aspect ratios with monotonic y placement", () => {
    const items = [
      { id: "portrait", width: 1080, height: 1920 },
      { id: "landscape", width: 1920, height: 1080 },
      { id: "square", width: 1000, height: 1000 },
      { id: "phone-shot", width: 1170, height: 2532 },
      { id: "ultra-tall", width: 500, height: 10000 },
      { id: "unknown", width: 0, height: 0 },
    ];
    const layout = computeMasonryLayout(items, 900, 200);
    assert.equal(layout.cards.length, items.length);

    // Every card y must be monotonically non-decreasing.
    for (let i = 1; i < layout.cards.length; i++) {
      assert.ok(layout.cards[i]!.y >= layout.cards[i - 1]!.y);
    }

    const byId = new Map(layout.cards.map((c) => [c.item.id, c]));
    assert.ok(byId.get("portrait")!.height > byId.get("square")!.height);
    assert.ok(byId.get("square")!.height > byId.get("landscape")!.height);
    // Ultra-tall screenshots are clamped to 0.42 so they don't break scroll ergonomics.
    assert.equal(byId.get("ultra-tall")!.height, Math.round(layout.colWidth / 0.42));
    // Missing dimensions default to 1:1 square.
    assert.equal(byId.get("unknown")!.height, layout.colWidth);
  });

  it("matches brute-force visibility for large masonry blocks", () => {
    const items = Array.from({ length: 400 }, (_, i) => ({
      id: `m-${i}`,
      width: 1000,
      height: 500 + ((i * 271) % 1800),
    }));
    const layout = computeMasonryLayout(items, 1200, 210, GRID_GAP);
    for (const [top, bottom] of [
      [-200, 600],
      [1200, 2400],
      [layout.height - 800, layout.height + 200],
    ]) {
      const fast = visibleMasonryCards(layout, top, bottom).map((c) => c.item.id);
      const exact = layout.cards
        .filter((c) => c.y + c.height >= top && c.y <= bottom)
        .map((c) => c.item.id);
      assert.deepEqual(fast, exact);
    }
  });

  it("supports minimized micro tiles down to 44px in both square and masonry layouts", () => {
    const gap = gridGapForSize(44);
    assert.equal(gap, 2);
    const microSq = computeUniformGridCell(1200, 44, "1:1", gap);
    assert.ok(microSq.cols >= 24, `expected >=24 cols, got ${microSq.cols}`);
    assert.ok(microSq.cellW <= 50 && microSq.cellW >= 40, `unexpected cellW ${microSq.cellW}`);

    const items = Array.from({ length: 30 }, (_, i) => ({ id: `s-${i}`, width: 1170, height: 2532 }));
    const microMasonry = computeMasonryLayout(items, 1200, 44, gap);
    assert.ok(microMasonry.cols >= 24);
    assert.ok(microMasonry.colWidth <= 50 && microMasonry.colWidth >= 40);
  });
});
