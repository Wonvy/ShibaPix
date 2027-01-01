import assert from "node:assert/strict";
import { test } from "node:test";
import { currentFilter, dayStart, dayValue, type FilterState } from "./filters.ts";

const base: FilterState = {
  activeView: "timeline",
  activeStorageId: null,
  activeAlbumId: "a",
  activePersonId: null,
  activePetId: null,
  activeSpecies: null,
  mediaTypeFilter: "all",
  formatFilter: "all",
  categoryFilter: "all",
  ratingFilter: 0,
  moreFilters: {},
  searchQuery: " ",
};

test("only what is set ends up in the filter", () => {
  assert.deepEqual(currentFilter({ ...base, activePetId: "p" }), {}, "only on the pets page");
  assert.deepEqual(currentFilter({ ...base, activeView: "pets", activeSpecies: "cat" }), { species: "cat" });
  assert.deepEqual(currentFilter(base), {});
  assert.deepEqual(currentFilter({ ...base, activeView: "albums", moreFilters: { tag: "trip" } }), { album_id: "a", tag: "trip" });
  assert.deepEqual(currentFilter({ ...base, activeView: "videos", ratingFilter: 3 }), { media_type: "video", min_rating: 3 });
  assert.deepEqual(currentFilter({ ...base, activeView: "audio", ratingFilter: 3 }), { media_type: "audio", min_rating: 3 });
  assert.deepEqual(currentFilter({ ...base, mediaTypeFilter: "audio" }), { media_type: "audio" });
  assert.deepEqual(currentFilter({ ...base, activeView: "map", ratingFilter: 3 }), {});
});

test("dates survive the way there and back, across clock changes", () => {
  for (const day of ["2026-12-31", "2024-02-29", "2026-03-08", "2026-11-01"]) {
    assert.equal(dayValue(dayStart(day)), day);
    assert.equal(dayValue(dayStart(day, 1), -1), day);
  }
  assert.equal(dayStart(""), undefined);
  assert.equal(dayValue(undefined), "");
});
