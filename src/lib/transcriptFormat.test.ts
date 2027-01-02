import assert from "node:assert/strict";
import { test } from "node:test";
import { activeCueIndex, cuesToSrt, cuesToTxt, formatCueClock, formatSrtTime, makeWaveformBars } from "./transcriptFormat.ts";

test("formats clocks and SRT subtitles accurately", () => {
  assert.equal(formatCueClock(0), "0:00");
  assert.equal(formatCueClock(65.9), "1:05");
  assert.equal(formatCueClock(3661), "1:01:01");
  assert.equal(formatSrtTime(1.25), "00:00:01,250");
  assert.equal(formatSrtTime(3661.5), "01:01:01,500");

  const cues = [
    { start: 0.5, end: 2.5, text: "你好世界。" },
    { start: 3.0, end: 5.2, text: "欢迎使用小柴相册。" },
  ];
  assert.equal(
    cuesToSrt(cues),
    "1\n00:00:00,500 --> 00:00:02,500\n你好世界。\n\n2\n00:00:03,000 --> 00:00:05,200\n欢迎使用小柴相册。",
  );
  assert.equal(cuesToTxt(cues, "你好世界。欢迎使用小柴相册。", false), "你好世界。欢迎使用小柴相册。");
  assert.equal(cuesToTxt(cues, "", true), "[0:00] 你好世界。\n[0:03] 欢迎使用小柴相册。");
});

test("finds active cue at playback time and generates deterministic waveform bars", () => {
  const cues = [
    { start: 1.0, end: 3.0, text: "First" },
    { start: 4.0, end: 6.5, text: "Second" },
  ];
  assert.equal(activeCueIndex(cues, 0.2), -1);
  assert.equal(activeCueIndex(cues, 1.5), 0);
  assert.equal(activeCueIndex(cues, 5.0), 1);
  assert.equal(activeCueIndex(cues, 9.0), -1);

  const a = makeWaveformBars("audio-1", 24);
  const b = makeWaveformBars("audio-1", 24);
  assert.deepEqual(a, b);
  assert.equal(a.length, 24);
  assert.ok(a.every((v) => v >= 0.18 && v <= 1));
});
