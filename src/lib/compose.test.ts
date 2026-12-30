import assert from "node:assert/strict";
import test from "node:test";
import { type CollageLayout, collageRects, coverCrop, formatDateRange, formatStamp } from "./compose.ts";
import { computeHistogram, histogramHeights } from "./histogram.ts";

const box = { x: 20, y: 20, w: 1000, h: 1300 };

test("collages fill the page without overlaps", () => {
  for (const layout of ["justified", "grid", "feature"] as CollageLayout[]) {
    for (let n = 1; n <= 30; n++) {
      const ratios = Array.from({ length: n }, (_, i) => [1.5, 0.67, 1.33, 1, 1.78][i % 5]!);
      const { rects } = collageRects(layout, ratios, box, 10);
      assert.equal(rects.length, n);
      let area = 0;
      rects.forEach((r, i) => {
        assert.ok(r && r.w > 0 && r.h > 0, `${layout} ${n} #${i}`);
        assert.ok(r.x >= box.x - 0.01 && r.x + r.w <= box.x + box.w + 0.01, `${layout} ${n} #${i} width`);
        assert.ok(r.y >= box.y - 0.01 && r.y + r.h <= box.y + box.h + 0.01, `${layout} ${n} #${i} height`);
        area += r.w * r.h;
        for (const o of rects.slice(i + 1)) {
          const overlap =
            Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x) > 0.01 &&
            Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y) > 0.01;
          assert.ok(!overlap, `${layout} ${n} overlap`);
        }
      });
      assert.ok(area > box.w * box.h * 0.8, `${layout} ${n} covers ${area / (box.w * box.h)}`);
    }
  }
});

test("nine pictures on a square page make the classic 3 x 3 grid", () => {
  const { rects } = collageRects("grid", new Array(9).fill(1.5), { x: 0, y: 0, w: 900, h: 900 }, 0);
  assert.deepEqual(rects[4], { x: 300, y: 300, w: 300, h: 300 });
});

test("a long strip keeps whole pictures and grows", () => {
  const { rects, height } = collageRects("strip", [2, 1], { x: 0, y: 0, w: 100, h: 1 }, 10);
  assert.equal(height, 160);
  assert.deepEqual(rects[1], { x: 0, y: 60, w: 100, h: 100 });
});

test("cover crop is centred and keeps the target shape", () => {
  assert.deepEqual(coverCrop(400, 200, 100, 100), { x: 100, y: 0, w: 200, h: 200 });
});

test("date stamps", () => {
  const at = new Date(2026, 4, 1, 9, 5).getTime() / 1000;
  assert.equal(formatStamp(at, "film"), "'26 05 01");
  assert.equal(formatStamp(at, "time"), "2026.05.01 09:05");
  assert.equal(formatStamp(at, "cn"), "2026年5月1日");
  assert.equal(formatDateRange([at + 3 * 86400, at]), "2026.05.01 – 05.04");
  assert.equal(formatDateRange([at]), "2026.05.01");
});

test("histogram counts, clipping and scaling", () => {
  const h = computeHistogram([0, 0, 0, 255, 255, 255, 255, 255, 100, 100, 100, 255, 100, 0, 0, 255]);
  assert.equal(h.pixels, 4);
  assert.equal(h.r[100], 2);
  assert.equal(h.g[0], 2);
  assert.equal(h.shadows, 0.25);
  assert.equal(h.highlights, 0.25);
  assert.equal(histogramHeights([h.r])[0]![100], 1);
});
