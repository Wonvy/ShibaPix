import assert from "node:assert/strict";
import test from "node:test";
import type { GridItem } from "./api.ts";
import { buildPhotoStacks } from "./stacks.ts";

function makeItem(overrides: Partial<GridItem> & { id: string; file_name: string; taken_at: number }): GridItem {
  return {
    media_type: "image",
    format: "jpeg",
    width: 4000,
    height: 3000,
    duration_ms: null,
    size_bytes: 3_000_000,
    is_favorite: false,
    has_compressed: false,
    compressed_size: null,
    original_cleaned: false,
    category: "",
    rating: 0,
    live: false,
    text_score: null,
    ...overrides,
  };
}

test("folds RAW+JPEG twin pairs and prefers JPEG or higher-rated member as cover", () => {
  const raw = makeItem({ id: "r1", file_name: "DSC0012.ARW", format: "raw", taken_at: 1000, size_bytes: 25_000_000 });
  const jpg = makeItem({ id: "j1", file_name: "DSC0012.JPG", format: "jpeg", taken_at: 1000, size_bytes: 6_000_000 });
  const res = buildPhotoStacks([raw, jpg], true, new Set());
  assert.equal(res.stackCount, 1);
  assert.equal(res.visibleItems.length, 1);
  assert.equal(res.visibleItems[0]?.id, "j1");
  const meta = res.byId.get("j1");
  assert.equal(meta?.kind, "raw_pair");
  assert.equal(meta?.count, 2);

  // Expanding the stack reveals both members
  const expanded = buildPhotoStacks([raw, jpg], true, new Set([meta!.key]));
  assert.equal(expanded.visibleItems.length, 2);
});

test("folds rapid burst shots while leaving screenshots unstacked", () => {
  const b1 = makeItem({ id: "b1", file_name: "IMG_101.JPG", taken_at: 5002, rating: 0 });
  const b2 = makeItem({ id: "b2", file_name: "IMG_102.JPG", taken_at: 5001, rating: 4 });
  const b3 = makeItem({ id: "b3", file_name: "IMG_103.JPG", taken_at: 5000, rating: 0 });
  const s1 = makeItem({ id: "s1", file_name: "Screenshot_1.png", taken_at: 4001, category: "screenshot" });
  const s2 = makeItem({ id: "s2", file_name: "Screenshot_2.png", taken_at: 4000, category: "screenshot" });

  const res = buildPhotoStacks([b1, b2, b3, s1, s2], true, new Set());
  assert.equal(res.stackCount, 1);
  assert.equal(res.hiddenCount, 2);
  // 4-star burst shot b2 becomes representative cover; 2 screenshots stay unstacked
  assert.deepEqual(
    res.visibleItems.map((x) => x.id),
    ["b2", "s1", "s2"],
  );
  assert.equal(res.byId.get("b2")?.kind, "burst");
  assert.equal(res.byId.get("b2")?.count, 3);
});
