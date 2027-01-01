import assert from "node:assert/strict";
import { test } from "node:test";
import type { Job, VlogPlan, VlogShot } from "./api.ts";
import {
  activeShotsAt,
  duplicateShot,
  effectiveTransition,
  eventDays,
  longest,
  moveShot,
  planDuration,
  shotSegments,
  splitShotAt,
  transitionLayerStyle,
  trimShotStart,
  vlogJob,
} from "./vlog.ts";

const shot = (media_id: string, length_ms = 3000): VlogShot => ({ media_id, start_ms: 0, length_ms, caption: "", sound: true });
const plan = (lengths: number[], transition: VlogPlan["transition"] = "fade"): VlogPlan => ({
  title: "", subtitle: "", aspect: "16:9", quality: "1080p", music: null, music_credit: "", transition,
  shots: lengths.map((ms, i) => shot(String(i), ms)),
});

test("vlog counts overlaps once", () => {
  assert.equal(planDuration(plan([3000, 3000, 3000])), 8000);
  assert.equal(planDuration(plan([3000, 900, 3000])), 6300);
  assert.equal(planDuration(plan([3000, 3000], "cut")), 6000);
  assert.equal(planDuration(plan([])), 0);
});

test("vlog segments and live playback overlap smoothly", () => {
  const p = plan([3000, 3000]);
  const segs = shotSegments(p);
  assert.equal(segs.length, 2);
  assert.deepEqual([segs[0]?.start_ms, segs[0]?.end_ms, segs[1]?.start_ms, segs[1]?.end_ms], [0, 3000, 2500, 5500]);
  // Mid-crossfade at 2750ms shows shot 0 underneath and shot 1 fading in at 0.5 opacity
  const mid = activeShotsAt(p, 2750);
  assert.equal(mid.length, 2);
  assert.equal(mid[0]?.index, 0);
  assert.equal(mid[1]?.index, 1);
  assert.equal(mid[1]?.opacity, 0.5);
});

test("vlog per-shot transition overrides compute overlaps and layer styles", () => {
  const p: VlogPlan = {
    title: "",
    subtitle: "",
    aspect: "16:9",
    quality: "1080p",
    music: null,
    music_credit: "",
    transition: "fade",
    shots: [
      shot("a", 3000),
      { ...shot("b", 3000), transition: "cut" },
      { ...shot("c", 3000), transition: "slide_left" },
      { ...shot("d", 3000), transition: "fade_black" },
    ],
  };

  assert.equal(effectiveTransition(p, 0), "cut");
  assert.equal(effectiveTransition(p, 1), "cut");
  assert.equal(effectiveTransition(p, 2), "slide_left");
  assert.equal(effectiveTransition(p, 3), "fade_black");

  // 3000 + 3000 (cut -> no overlap) + 2500 (slide_left -> 500ms overlap) + 2500 (fade_black -> 500ms overlap) = 11000
  assert.equal(planDuration(p), 11000);

  // Midpoint of slide_left between shot 1 and shot 2 is at 5750ms
  const slideMid = activeShotsAt(p, 5750);
  assert.equal(slideMid.length, 2);
  assert.equal(slideMid[0]?.exitTransition?.type, "slide_left");
  assert.equal(slideMid[1]?.enterTransition?.type, "slide_left");
  assert.equal(transitionLayerStyle(slideMid[0]!).transform, "translate3d(-50.000%, 0, 0)");
  assert.equal(transitionLayerStyle(slideMid[1]!).transform, "translate3d(50.000%, 0, 0)");

  // Midpoint of fade_black between shot 2 and shot 3 is at 8250ms (both layers fade to black = 0)
  const blackMid = activeShotsAt(p, 8250);
  assert.equal(blackMid.length, 2);
  assert.equal(blackMid[0]?.opacity, 0);
  assert.equal(blackMid[1]?.opacity, 0);
});

test("vlog splits, duplicates, and trims video start", () => {
  const clip: VlogShot = { media_id: "v1", start_ms: 1000, length_ms: 4000, caption: "hi", sound: true };
  const videoMedia = { video: true, duration_ms: 10_000, file_name: "v1.mp4" };
  const split = splitShotAt([clip], 0, 1500, videoMedia);
  assert.ok(split && split.length === 2);
  assert.deepEqual(
    split.map((s) => [s.start_ms, s.length_ms]),
    [
      [1000, 1500],
      [2500, 2500],
    ],
  );
  assert.equal(splitShotAt([clip], 0, 200, videoMedia), null);
  assert.equal(duplicateShot([clip], 0).length, 2);

  const trimmed = trimShotStart(clip, 2200, videoMedia);
  assert.deepEqual([trimmed.start_ms, trimmed.length_ms], [2200, 2800]);
});

test("vlog moves shots", () => {
  const ids = (from: number, to: number) => moveShot(["a", "b", "c"].map((id) => shot(id)), from, to).map((s) => s.media_id).join("");
  assert.deepEqual([ids(0, 2), ids(2, 0), ids(1, 9), ids(7, 0)], ["bca", "cab", "acb", "abc"]);
});

test("vlog ends clips with their video", () => {
  assert.equal(longest({ ...shot("a"), start_ms: 2000 }, { video: true, duration_ms: 6000, file_name: "a.mp4" }), 4000);
  assert.equal(longest(shot("a"), { video: false, duration_ms: null, file_name: "a.jpg" }), 60000);
  assert.equal(longest(shot("a"), undefined), 60000);
});

test("vlog names days", () => {
  const at = (day: number, hour: number) => new Date(2026, 9, day, hour).getTime() / 1000;
  assert.equal(eventDays({ from: at(3, 9), to: at(3, 20) }, "zh"), "2026年10月3日");
  assert.equal(eventDays({ from: at(3, 9), to: at(4, 1) }, "zh"), "2026年10月3日");
  assert.match(eventDays({ from: at(3, 9), to: at(5, 18) }, "en"), /October 3.*5, 2026/);
  assert.equal(eventDays({ from: at(3, 1), to: at(3, 2) }, "zh"), "2026年10月3日");
});

test("vlog finds the last job of a draft", () => {
  const job = (id: string, vlog_id: string, created_at: number) => ({ id, kind: "vlog", params: { vlog_id }, created_at }) as unknown as Job;
  assert.equal(vlogJob([job("a", "x", 1), job("b", "x", 3), job("c", "y", 9)], "x")?.id, "b");
  assert.equal(vlogJob([], "x"), undefined);
});
