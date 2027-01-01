import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anchorAtTrackY,
  computeScrubberLayout,
  formatYearMonth,
  type MonthAnchor,
  SCRUBBER_PAD_Y,
  scrollToTrackY,
  trackYToScrollTop,
} from "./timelineScrubber.ts";

const makeAnchor = (year: number, month: number, offsetPx: number, rowIndex = 0): MonthAnchor => ({
  label: formatYearMonth(year, month),
  year,
  month,
  rowIndex,
  offsetPx,
});

test("timeline scrubber maps anchors proportionally and avoids label/dot collisions", () => {
  const anchors: MonthAnchor[] = [
    makeAnchor(2025, 11, 0, 0),
    makeAnchor(2025, 10, 40, 2), // very close dot -> filtered when track is small
    makeAnchor(2024, 12, 2000, 10),
    makeAnchor(2024, 6, 3500, 20),
    makeAnchor(2023, 8, 5000, 30),
    makeAnchor(2022, 1, 9000, 50),
  ];

  const layout = computeScrubberLayout(anchors, 10_000, 500);
  assert.equal(layout.years.map((y) => y.year).join(","), "2025,2024,2023,2022");
  // 2025/10 is only ~1.9px after 2025/11 on a 500px track, so it is thinned out
  assert.equal(layout.dots.length, 5);
  assert.equal(layout.dots[0]?.y, SCRUBBER_PAD_Y);
  // 2024/6 is at 35% of totalHeight
  const midDot = layout.dots.find((d) => d.year === 2024 && d.month === 6);
  assert.ok(midDot);
  assert.ok(Math.abs(midDot.ratio - 0.35) < 1e-6);
});

test("timeline scrubber round-trips scroll position and looks up year/month accurately", () => {
  const anchors: MonthAnchor[] = [
    makeAnchor(2025, 6, 168, 1), // after Memories banner
    makeAnchor(2024, 6, 3000, 20),
    makeAnchor(2023, 1, 7000, 50),
  ];
  const totalHeight = 10_000;
  const trackHeight = 600;
  const maxScroll = 9200;

  const midY = scrollToTrackY(4600, maxScroll, trackHeight);
  assert.ok(Math.abs(trackYToScrollTop(midY, maxScroll, trackHeight) - 4600) < 1e-6);

  // Top clamps to newest anchor even before first header offset
  const topHit = anchorAtTrackY(anchors, totalHeight, trackHeight, 0);
  assert.equal(topHit?.label, "2025 / 06");

  // Around 35% of track should resolve to 2024 / 06
  const y35 = SCRUBBER_PAD_Y + 0.35 * (trackHeight - SCRUBBER_PAD_Y * 2);
  const midHit = anchorAtTrackY(anchors, totalHeight, trackHeight, y35);
  assert.equal(midHit?.label, "2024 / 06");

  // Bottom resolves to 2023 / 01
  const botHit = anchorAtTrackY(anchors, totalHeight, trackHeight, trackHeight);
  assert.equal(botHit?.label, "2023 / 01");
});
