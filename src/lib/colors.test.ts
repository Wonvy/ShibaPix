import assert from "node:assert/strict";
import test from "node:test";
import {
  bucketsFromMask,
  COLOR_SWATCHES,
  findColorSwatch,
  isLightHex,
  parseColorFilter,
  parseColorPalette,
  toggleColorFilter,
} from "./colors.ts";

test("color palette parsing validates hex entries cleanly", () => {
  assert.deepEqual(parseColorPalette("#95ec69,#ededed,#fa5151"), ["#95ec69", "#ededed", "#fa5151"]);
  assert.deepEqual(parseColorPalette("  #1e88e5 , bad , #000000 "), ["#1e88e5", "#000000"]);
  assert.deepEqual(parseColorPalette(null), []);
});

test("color bucket bitmask decodes in canonical chromatic-first order", () => {
  const mask = (1 << 3) | (1 << 0) | (1 << 9); // green + red + white
  assert.deepEqual(bucketsFromMask(mask), ["red", "green", "white"]);
  assert.deepEqual(bucketsFromMask(0), []);
  assert.equal(COLOR_SWATCHES.length, 12);
});

test("single-click color toggle selects, switches, and clears cleanly", () => {
  assert.equal(toggleColorFilter(undefined, "green"), "green");
  assert.equal(toggleColorFilter("green", "blue"), "blue");
  assert.equal(toggleColorFilter("blue", "blue"), undefined);
  assert.deepEqual(parseColorFilter("red, white, invalid"), ["red", "white"]);
  assert.equal(findColorSwatch("GREEN")?.id, "green");
  assert.equal(isLightHex("#f5f5f5"), true);
  assert.equal(isLightHex("#1c1d21"), false);
});
