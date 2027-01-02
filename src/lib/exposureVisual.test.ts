import assert from "node:assert/strict";
import test from "node:test";
import {
  computeApertureVisual,
  computeEvVisual,
  computeFocalVisual,
  computeIsoVisual,
  computeShutterVisual,
  parseApertureNumber,
  parseFocalMm,
  parseShutterSeconds,
} from "./exposureVisual.ts";

test("aperture visual opens wider at f/1.4 than f/11 and classifies DoF", () => {
  const fast = computeApertureVisual(1.4);
  const mid = computeApertureVisual(4.0);
  const small = computeApertureVisual(11);
  assert.ok(fast.openRatio > mid.openRatio && mid.openRatio > small.openRatio);
  assert.equal(fast.dof, "shallow");
  assert.equal(mid.dof, "balanced");
  assert.equal(small.dof, "deep");
  assert.equal(parseApertureNumber(null, "f/2.8"), 2.8);
});

test("shutter visual maps fast freeze vs long exposure accurately", () => {
  const fast = computeShutterVisual(1 / 2000);
  const hand = computeShutterVisual(1 / 125);
  const slow = computeShutterVisual(1.5);
  assert.ok(fast.speedRatio > hand.speedRatio && hand.speedRatio > slow.speedRatio);
  assert.equal(fast.motion, "freeze");
  assert.equal(hand.motion, "handheld");
  assert.equal(slow.motion, "long");
  assert.ok(Math.abs(parseShutterSeconds(null, "1/250s")! - 0.004) < 1e-6);
  assert.equal(parseShutterSeconds(null, "2.5s"), 2.5);
});

test("focal visual computes true 35mm optical field-of-view degrees", () => {
  const wide = computeFocalVisual(16, 24);
  const std = computeFocalVisual(50, 50);
  const tele = computeFocalVisual(135, 200);
  assert.equal(wide.fovDeg, 84);
  assert.equal(wide.category, "wide");
  assert.equal(std.fovDeg, 47);
  assert.equal(std.category, "standard");
  assert.equal(tele.fovDeg, 12);
  assert.equal(tele.category, "telephoto");
  assert.equal(parseFocalMm(null, "35mm"), 35);
});

test("ISO and EV visual meters scale cleanly across photography stops", () => {
  const base = computeIsoVisual(100);
  const high = computeIsoVisual(6400);
  assert.ok(high.gainRatio > base.gainRatio);
  assert.equal(base.tier, "base");
  assert.equal(high.tier, "high");

  const ev = computeEvVisual(-0.67, 12.4);
  assert.ok(ev.biasPos < 0.5 && ev.biasPos > 0.35);
  assert.equal(ev.biasOverflow, 0);
  assert.equal(ev.lightTier, "daylight");
});
