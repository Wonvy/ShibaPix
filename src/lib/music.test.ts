import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GENRES, MOODS, musicLength, type MusicLength } from "./music.ts";

test("every length belongs to one group", () => {
  for (const s of [1, 120, 121, 240, 241, 900]) {
    const fits = (["short", "middle", "long"] as MusicLength[]).filter((l) => {
      const { min_s = 0, max_s = Number.POSITIVE_INFINITY } = musicLength(l);
      return s >= min_s && s <= max_s;
    });
    assert.equal(fits.length, 1, String(s));
  }
  assert.deepEqual(musicLength(""), {});
});

test("moods and genres are those the core knows", () => {
  const core = readFileSync(new URL("../../crates/core/src/music.rs", import.meta.url), "utf8");
  const part = (name: string) => core.slice(core.indexOf(`const ${name}`)).split("];")[0] ?? "";
  const words = (text: string) => [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual([...MOODS].sort(), words(part("MOODS")));
  assert.deepEqual([...GENRES].sort(), words(part("GENRES")));
});
