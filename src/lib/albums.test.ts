import assert from "node:assert/strict";
import test from "node:test";
import { findAlbumByName, isDuplicateAlbumError, normalizeAlbumName } from "./albums.ts";
import type { Album } from "./api.ts";

const makeAlbum = (id: string, name: string, rules: Album["rules"] = null): Album => ({
  id,
  name,
  description: "",
  cover_media_id: null,
  item_count: 0,
  created_at: 0,
  updated_at: 0,
  rules,
});

test("findAlbumByName matches trimmed and case-insensitive album names", () => {
  const albums = [
    makeAlbum("1", "旅行"),
    makeAlbum("2", "Summer Trip"),
    makeAlbum("3", "Smart Favorites", { favorites_only: true }),
  ];

  assert.equal(normalizeAlbumName("  Summer Trip  "), "summer trip");
  assert.equal(findAlbumByName(albums, "旅行")?.id, "1");
  assert.equal(findAlbumByName(albums, "  旅行 ")?.id, "1");
  assert.equal(findAlbumByName(albums, "summer trip")?.id, "2");
  assert.equal(findAlbumByName(albums, "smart favorites")?.id, "3");
  assert.equal(findAlbumByName(albums, "   "), undefined);
  assert.equal(findAlbumByName(albums, "Autumn"), undefined);
});

test("findAlbumByName excludes the album currently being renamed", () => {
  const albums = [makeAlbum("1", "Trip"), makeAlbum("2", "Family")];

  assert.equal(findAlbumByName(albums, "trip", "1"), undefined);
  assert.equal(findAlbumByName(albums, "Family", "1")?.id, "2");
});

test("isDuplicateAlbumError detects backend duplicate error", () => {
  assert.equal(isDuplicateAlbumError("store error: album name already exists: Trip"), true);
  assert.equal(isDuplicateAlbumError(new Error("album name already exists: 旅行")), true);
  assert.equal(isDuplicateAlbumError("network error"), false);
});
