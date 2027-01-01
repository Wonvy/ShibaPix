import assert from "node:assert/strict";
import { test } from "node:test";
import type { GridItem } from "./api.ts";
import { onThisDay } from "./memories.ts";

test("only this day, only earlier years, the best photo first", () => {
  const item = (id: string, at: Date, more: Partial<GridItem> = {}) =>
    ({ id, taken_at: at.getTime() / 1000, rating: 0, is_favorite: false, category: "", ...more }) as GridItem;
  const list = [
    item("today", new Date(2026, 11, 30, 9)),
    item("a", new Date(2025, 11, 30, 0, 0, 1)),
    item("best", new Date(2025, 11, 30, 23, 59), { rating: 5 }),
    item("shot", new Date(2025, 11, 30, 12), { category: "screenshot" }),
    item("memo", new Date(2025, 11, 30, 13), { media_type: "audio" }),
    item("next day", new Date(2025, 11, 31)),
    item("old", new Date(2019, 11, 30, 12)),
  ];
  const found = onThisDay(list, new Date(2026, 11, 30, 20));
  assert.deepEqual(found.map((m) => [m.year, m.ago, m.items.map((i) => i.id)]), [
    [2025, 1, ["best", "a"]],
    [2019, 7, ["old"]],
  ]);
});
