import assert from "node:assert/strict";
import { test } from "node:test";
import { currentFilter, dayStart, dayValue, type FilterState, TEXT_HAS_MIN, TEXT_HEAVY_MIN, TEXT_NONE_MAX, textPresetOf, textPresetPatch } from "./filters.ts";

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
  assert.deepEqual(currentFilter({ ...base, activePetId: "p" }), { media_type: "visual" }, "only on the pets page");
  assert.deepEqual(currentFilter({ ...base, activeView: "pets", activeSpecies: "cat" }), { species: "cat", media_type: "visual" });
  assert.deepEqual(currentFilter(base), { media_type: "visual" });
  assert.deepEqual(currentFilter({ ...base, activeView: "albums", moreFilters: { tag: "trip" } }), { album_id: "a", tag: "trip", media_type: "visual" });
  assert.deepEqual(currentFilter({ ...base, activeView: "videos", ratingFilter: 3 }), { media_type: "video", min_rating: 3 });
  assert.deepEqual(currentFilter({ ...base, activeView: "audio", ratingFilter: 3 }), { media_type: "audio", min_rating: 3 });
  assert.deepEqual(currentFilter({ ...base, mediaTypeFilter: "audio" }), { media_type: "visual" });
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

test("text-density filter presets round-trip cleanly", () => {
  assert.equal(textPresetOf({}), "all");
  assert.deepEqual(textPresetPatch("has_text"), { min_text_score: TEXT_HAS_MIN, max_text_score: undefined });
  assert.equal(textPresetOf(textPresetPatch("has_text")), "has_text");
  assert.deepEqual(textPresetPatch("text_heavy"), { min_text_score: TEXT_HEAVY_MIN, max_text_score: undefined });
  assert.equal(textPresetOf(textPresetPatch("text_heavy")), "text_heavy");
  assert.deepEqual(textPresetPatch("no_text"), { min_text_score: undefined, max_text_score: TEXT_NONE_MAX });
  assert.equal(textPresetOf(textPresetPatch("no_text")), "no_text");
  assert.equal(textPresetOf(textPresetPatch("all")), "all");
});
