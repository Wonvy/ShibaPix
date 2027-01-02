import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSolarGradient,
  collectSameDayMarkers,
  dayPositionFromTimestamp,
  parseClockMinutes,
  phaseOfHour,
} from "./timeRuler.ts";

test("computes exact 24-hour ruler position and day phase from local timestamps", () => {
  const tsMidnight45 = Math.floor(new Date(2025, 0, 20, 0, 45, 0).getTime() / 1000);
  const p1 = dayPositionFromTimestamp(tsMidnight45);
  assert.equal(p1.timeLabel, "00:45");
  assert.equal(p1.dayKey, "2025-01-20");
  assert.equal(p1.phase, "lateNight");
  assert.ok(Math.abs(p1.pct - (45 / 1440) * 100) < 0.01);

  const tsNoon = Math.floor(new Date(2025, 0, 20, 12, 0, 0).getTime() / 1000);
  const p2 = dayPositionFromTimestamp(tsNoon);
  assert.equal(p2.timeLabel, "12:00");
  assert.equal(p2.phase, "noon");
  assert.ok(Math.abs(p2.pct - 50) < 0.01);

  assert.equal(phaseOfHour(5), "dawn");
  assert.equal(phaseOfHour(7), "morning");
  assert.equal(phaseOfHour(18), "evening");
  assert.equal(phaseOfHour(22), "night");
});

test("parses sunrise/sunset clock strings and generates solar horizon gradient", () => {
  assert.equal(parseClockMinutes("05:32"), 332);
  assert.equal(parseClockMinutes("18:41:10"), 1121);
  assert.equal(parseClockMinutes("invalid"), null);

  const grad = buildSolarGradient(332, 1121);
  assert.ok(grad.startsWith("linear-gradient(90deg,"));
  assert.ok(grad.includes("23.1%")); // sunrise ~23.1%
  assert.ok(grad.includes("77.8%")); // sunset ~77.8%
});

test("collects and deduplicates same-day sibling photo markers", () => {
  const base = (h: number, m: number) => Math.floor(new Date(2025, 5, 1, h, m, 0).getTime() / 1000);
  const otherDay = Math.floor(new Date(2025, 5, 2, 10, 0, 0).getTime() / 1000);

  const markers = collectSameDayMarkers(
    [
      { id: "a", taken_at: base(8, 10), file_name: "A.JPG" },
      { id: "b", taken_at: base(8, 11), file_name: "B.JPG" }, // burst within 0.45% -> deduped
      { id: "cur", taken_at: base(14, 30), file_name: "CUR.JPG" },
      { id: "c", taken_at: base(18, 45), file_name: "C.JPG" },
      { id: "d", taken_at: otherDay, file_name: "OTHER.JPG" },
    ],
    "cur",
    base(14, 30),
  );

  assert.equal(markers.length, 2);
  assert.equal(markers[0]!.id, "a");
  assert.equal(markers[1]!.id, "c");
});
