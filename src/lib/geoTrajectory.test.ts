import assert from "node:assert/strict";
import test from "node:test";
import type { GeoMediaPoint } from "./api.ts";
import {
  buildGeoTrajectory,
  computeCanonicalArc,
  computeOverlapStrokeStyle,
  distanceToQuadBezier,
  evalQuadBezier,
  exportFrameTimeline,
  formatTrailSpeed,
  haversineKm,
  MAX_TRAIL_SPEED,
  MIN_TRAIL_SPEED,
  sampleTrajectoryAt,
  sliceQuadBezier,
  sliderFromSpeed,
  speedFromSlider,
  timeMsForStop,
} from "./geoTrajectory.ts";

const makePt = (
  id: string,
  takenAt: number,
  lat: number,
  lon: number,
  locationName?: string,
): GeoMediaPoint => ({
  id,
  file_name: `${id}.jpg`,
  media_type: "image",
  taken_at: takenAt,
  gps_lat: lat,
  gps_lon: lon,
  location_name: locationName ?? null,
  width: 4000,
  height: 3000,
  is_favorite: false,
});

test("sorts chronologically, merges consecutive jitter into one stop, and tracks revisits", () => {
  const pts = [
    // Out-of-order input (just like backend DESC order)
    makePt("p5", 5000, 31.2306, 121.4739, "中国 · 上海市 | Shanghai, China"),
    makePt("p3", 3000, 30.2741, 120.1551, "中国 · 浙江省 · 杭州市 | Hangzhou, China"),
    makePt("p4", 3120, 30.2746, 120.1554, "中国 · 浙江省 · 杭州市 | Hangzhou, China"), // ~60m jitter
    makePt("p1", 1000, 31.2304, 121.4737, "中国 · 上海市 | Shanghai, China"),
    makePt("p2", 1050, 31.2308, 121.4741, "中国 · 上海市 | Shanghai, China"), // ~58m jitter
  ];

  const traj = buildGeoTrajectory(pts);
  assert.equal(traj.stops.length, 3);
  assert.equal(traj.legs.length, 2);

  // Chronological order: Shanghai (visit 1) -> Hangzhou (visit 1) -> Shanghai (visit 2)
  assert.equal(traj.stops[0]!.items.length, 2);
  assert.equal(traj.stops[0]!.visitNumber, 1);
  assert.equal(traj.stops[1]!.items.length, 2);
  assert.equal(traj.stops[1]!.visitNumber, 1);
  assert.equal(traj.stops[2]!.items.length, 1);
  assert.equal(traj.stops[2]!.placeId, traj.stops[0]!.placeId);
  assert.equal(traj.stops[2]!.visitNumber, 2);

  // Shanghai -> Hangzhou and Hangzhou -> Shanghai share ONE corridor with 2 passes
  assert.equal(traj.corridors.length, 1);
  assert.equal(traj.maxCorridorPasses, 2);
  assert.equal(traj.legs[0]!.corridorId, traj.legs[1]!.corridorId);
  assert.equal(traj.legs[0]!.passIndex, 1);
  assert.equal(traj.legs[1]!.passIndex, 2);
  assert.equal(traj.legs[0]!.corridorTotalPasses, 2);
  assert.ok(traj.totalDistanceKm > 300 && traj.totalDistanceKm < 360);
});

test("matches nearby inter-city trips to the same corridor while separating distinct cities", () => {
  const pts = [
    makePt("t1", 1000, 31.2304, 121.4737, "上海"), // Shanghai center
    makePt("t2", 2000, 39.9042, 116.4074, "北京"), // Beijing center
    makePt("t3", 3000, 31.1443, 121.8083, "上海"), // Shanghai Pudong (~33km from center — still within 35km tolerance for ~1070km flight)
    makePt("t4", 4000, 40.0799, 116.6031, "北京"), // Beijing PEK airport (~25km from center)
    makePt("t5", 5000, 35.6762, 139.6503, "东京"), // Tokyo (distinct corridor)
  ];

  const traj = buildGeoTrajectory(pts);
  assert.equal(traj.stops.length, 5);
  assert.equal(traj.legs.length, 4);
  assert.equal(traj.corridors.length, 2);

  // First 3 legs are Shanghai <-> Beijing
  assert.equal(traj.legs[0]!.corridorId, traj.legs[1]!.corridorId);
  assert.equal(traj.legs[1]!.corridorId, traj.legs[2]!.corridorId);
  assert.equal(traj.legs[2]!.passIndex, 3);
  assert.equal(traj.maxCorridorPasses, 3);

  // 4th leg is Beijing -> Tokyo (separate corridor with 1 pass)
  assert.notEqual(traj.legs[3]!.corridorId, traj.legs[0]!.corridorId);
  assert.equal(traj.legs[3]!.passIndex, 1);
});

test("canonical arcs produce identical geometry for A->B and B->A so lines stack cleanly", () => {
  const a = { x: 100, y: 240 };
  const b = { x: 420, y: 180 };
  const ab = computeCanonicalArc(a, b);
  const ba = computeCanonicalArc(b, a);

  assert.ok(Math.abs(ab.cp.x - ba.cp.x) < 1e-9);
  assert.ok(Math.abs(ab.cp.y - ba.cp.y) < 1e-9);

  // Midpoint at t=0.5 matches identically in both directions
  const midAB = evalQuadBezier(ab, 0.5).point;
  const midBA = evalQuadBezier(ba, 0.5).point;
  assert.ok(Math.abs(midAB.x - midBA.x) < 1e-9);
  assert.ok(Math.abs(midAB.y - midBA.y) < 1e-9);

  // Partial slice [0, 0.5] ends at midpoint
  const half = sliceQuadBezier(ab, 0, 0.5);
  assert.ok(Math.abs(half.p1.x - midAB.x) < 1e-9);
  assert.ok(Math.abs(half.p1.y - midAB.y) < 1e-9);

  // Distance to point right on curve is near 0
  assert.ok(distanceToQuadBezier(midAB, ab) < 1.5);
});

test("overlap stroke styles monotonically deepen color and/or thicken lines with pass count", () => {
  const d1 = computeOverlapStrokeStyle(1, "depth");
  const d3 = computeOverlapStrokeStyle(3, "depth");
  const d8 = computeOverlapStrokeStyle(8, "depth");
  assert.equal(d1.lineWidth, d3.lineWidth);
  assert.ok(d1.alpha < d3.alpha && d3.alpha < d8.alpha);
  assert.ok(d1.intensity < d3.intensity && d3.intensity < d8.intensity);

  const w1 = computeOverlapStrokeStyle(1, "width");
  const w3 = computeOverlapStrokeStyle(3, "width");
  const w8 = computeOverlapStrokeStyle(8, "width");
  assert.equal(w1.alpha, w3.alpha);
  assert.ok(w1.lineWidth < w3.lineWidth && w3.lineWidth < w8.lineWidth);

  const b1 = computeOverlapStrokeStyle(1, "both");
  const b4 = computeOverlapStrokeStyle(4, "both");
  assert.ok(b1.lineWidth < b4.lineWidth);
  assert.ok(b1.alpha < b4.alpha);
  assert.ok(b1.intensity < b4.intensity);
});

test("playback sampling advances through initial stop, travel legs, arrival dwells, and completion", () => {
  const pts = [
    makePt("s0", 1000, 31.23, 121.47, "上海"),
    makePt("s1", 2000, 30.27, 120.15, "杭州"),
    makePt("s2", 3000, 32.06, 118.79, "南京"),
  ];
  const traj = buildGeoTrajectory(pts);
  assert.equal(traj.stops.length, 3);
  assert.equal(traj.legs.length, 2);

  // Start dwell at stop 0
  const atStart = sampleTrajectoryAt(traj, 0);
  assert.equal(atStart.currentStopIndex, 0);
  assert.equal(atStart.completedLegs, 0);
  assert.equal(atStart.activeLegIndex, null);
  assert.equal(atStart.finished, false);

  // Midpoint of first leg travel
  const leg0Start = timeMsForStop(traj, 1) - traj.legs[0]!.travelDurationMs;
  const midLeg0 = sampleTrajectoryAt(traj, leg0Start + traj.legs[0]!.travelDurationMs * 0.5);
  assert.equal(midLeg0.activeLegIndex, 0);
  assert.ok(midLeg0.activeLegProgress > 0.45 && midLeg0.activeLegProgress < 0.55);
  assert.equal(midLeg0.arrivalProgress, null);

  // Jumping directly to stop 1 lands on arrival dwell of stop 1
  const atStop1 = sampleTrajectoryAt(traj, timeMsForStop(traj, 1) + 50);
  assert.equal(atStop1.currentStopIndex, 1);
  assert.equal(atStop1.completedLegs, 1);
  assert.equal(atStop1.activeLegIndex, null);
  assert.ok(atStop1.arrivalProgress !== null && atStop1.arrivalProgress > 0);

  // End of timeline
  const atEnd = sampleTrajectoryAt(traj, traj.totalDurationMs);
  assert.equal(atEnd.currentStopIndex, 2);
  assert.equal(atEnd.completedLegs, 2);
  assert.equal(atEnd.finished, true);
  assert.equal(atEnd.normalizedProgress, 1);
});

test("haversine distance computes known city separation accurately", () => {
  // Shanghai -> Beijing is ~1,068 km
  const km = haversineKm(31.2304, 121.4737, 39.9042, 116.4074);
  assert.ok(km > 1050 && km < 1090);
});

test("logarithmic speed slider spans 0.5x to 64x smoothly and round-trips", () => {
  assert.equal(speedFromSlider(0), MIN_TRAIL_SPEED);
  assert.equal(speedFromSlider(1), MAX_TRAIL_SPEED);

  const s1 = speedFromSlider(sliderFromSpeed(1));
  const s8 = speedFromSlider(sliderFromSpeed(8));
  const s32 = speedFromSlider(sliderFromSpeed(32));
  assert.equal(s1, 1);
  assert.equal(s8, 8);
  assert.equal(s32, 32);

  assert.equal(formatTrailSpeed(0.5), "0.5×");
  assert.equal(formatTrailSpeed(1), "1×");
  assert.equal(formatTrailSpeed(16), "16×");
});

test("exportFrameTimeline scales trajectory cleanly to custom video duration with final hold", () => {
  const pts = [
    makePt("s0", 1000, 31.23, 121.47, "上海"),
    makePt("s1", 2000, 30.27, 120.15, "杭州"),
    makePt("s2", 3000, 32.06, 118.79, "南京"),
  ];
  const traj = buildGeoTrajectory(pts);
  const fps = 30;
  const totalFrames = 300; // 10 seconds

  const first = exportFrameTimeline(traj, 0, totalFrames, fps, 1.5);
  assert.equal(first.snap.currentStopIndex, 0);
  assert.equal(first.isHoldTail, false);
  assert.equal(first.arrivalElapsedMs, 0);

  const mid = exportFrameTimeline(traj, 128, totalFrames, fps, 1.5);
  assert.ok(mid.timeMs > 0 && mid.timeMs < traj.totalDurationMs);
  assert.equal(mid.isHoldTail, false);

  const holdStart = exportFrameTimeline(traj, 260, totalFrames, fps, 1.5);
  assert.equal(holdStart.isHoldTail, true);
  assert.equal(holdStart.snap.finished, true);
  assert.equal(holdStart.snap.completedLegs, 2);

  const last = exportFrameTimeline(traj, totalFrames - 1, totalFrames, fps, 1.5);
  assert.equal(last.isHoldTail, true);
  assert.equal(last.snap.finished, true);
  assert.ok(last.arrivalElapsedMs > 1000);
});
