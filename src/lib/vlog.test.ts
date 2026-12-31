import assert from "node:assert/strict";
import { test } from "node:test";
import type { Job, VlogPlan, VlogShot } from "./api.ts";
import { eventDays, longest, moveShot, planDuration, vlogJob } from "./vlog.ts";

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
