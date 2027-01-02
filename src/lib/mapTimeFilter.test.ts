import assert from "node:assert/strict";
import test from "node:test";
import type { GeoMediaPoint } from "./api.ts";
import {
  filterGeoPointsByTime,
  formatMapTimeFilterLabel,
  isTimeFilterActive,
  stepMapTimeFilter,
  summarizeGeoPointCalendar,
} from "./mapTimeFilter.ts";

function pt(id: string, year: number, month: number, day: number): GeoMediaPoint {
  return {
    id,
    file_name: `${id}.jpg`,
    media_type: "image",
    taken_at: Math.floor(new Date(year, month - 1, day, 12, 0, 0).getTime() / 1000),
    gps_lat: 31.23,
    gps_lon: 121.47,
    location_name: "Shanghai",
    width: 1200,
    height: 800,
    is_favorite: false,
  };
}

const sample = [
  pt("a", 2025, 11, 10),
  pt("b", 2026, 5, 1),
  pt("c", 2026, 5, 22),
  pt("d", 2026, 10, 5),
  pt("e", 2027, 1, 2),
];

test("summarizes calendar years and months descending", () => {
  const cal = summarizeGeoPointCalendar(sample);
  assert.deepEqual(
    cal.map((y) => [y.year, y.count]),
    [
      [2027, 1],
      [2026, 3],
      [2025, 1],
    ],
  );
  assert.deepEqual(cal[1]?.months, { 5: 2, 10: 1 });
});

test("filters by year, month, recent days, and custom date range", () => {
  const now = new Date(2027, 0, 3, 12, 0, 0);
  assert.equal(filterGeoPointsByTime(sample, { kind: "all" }, now).length, 5);
  assert.deepEqual(
    filterGeoPointsByTime(sample, { kind: "year", year: 2026 }, now).map((p) => p.id),
    ["b", "c", "d"],
  );
  assert.deepEqual(
    filterGeoPointsByTime(sample, { kind: "month", year: 2026, month: 5 }, now).map((p) => p.id),
    ["b", "c"],
  );
  assert.deepEqual(
    filterGeoPointsByTime(sample, { kind: "days", days: 30 }, now).map((p) => p.id),
    ["e"],
  );
  assert.deepEqual(
    filterGeoPointsByTime(
      sample,
      { kind: "custom", from: "2026-05-15", to: "2026-10-10" },
      now,
    ).map((p) => p.id),
    ["c", "d"],
  );
  // Gracefully handles inverted custom dates
  assert.deepEqual(
    filterGeoPointsByTime(
      sample,
      { kind: "custom", from: "2026-10-10", to: "2026-05-15" },
      now,
    ).map((p) => p.id),
    ["c", "d"],
  );
});

test("steps across year boundaries for month filters", () => {
  assert.deepEqual(stepMapTimeFilter({ kind: "month", year: 2027, month: 1 }, -1), {
    kind: "month",
    year: 2026,
    month: 12,
  });
  assert.deepEqual(stepMapTimeFilter({ kind: "month", year: 2026, month: 12 }, 1), {
    kind: "month",
    year: 2027,
    month: 1,
  });
  assert.deepEqual(stepMapTimeFilter({ kind: "year", year: 2026 }, 1), {
    kind: "year",
    year: 2027,
  });
});

test("formats Chinese labels and detects active status", () => {
  const now = new Date(2027, 0, 2);
  const labels = {
    all: "全部时间",
    thisYear: "今年",
    thisMonth: "本月",
    last30d: "近 30 天",
    last1y: "近 1 年",
    custom: "自定义",
  };
  assert.equal(isTimeFilterActive({ kind: "all" }), false);
  assert.equal(isTimeFilterActive({ kind: "custom", from: "", to: "" }), false);
  assert.equal(isTimeFilterActive({ kind: "month", year: 2026, month: 5 }), true);
  assert.equal(formatMapTimeFilterLabel({ kind: "year", year: 2027 }, "zh", labels, now), "今年 (2027)");
  assert.equal(formatMapTimeFilterLabel({ kind: "month", year: 2026, month: 5 }, "zh", labels, now), "2026年5月");
});
