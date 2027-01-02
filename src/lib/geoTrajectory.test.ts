import assert from "node:assert/strict";
import test from "node:test";
import type { GeoMediaPoint } from "./api.ts";
import {
  buildGeoTrajectory,
  computeCanonicalArc,
  computeOverviewCamera,
  computeOverlapStrokeStyle,
  computeTrajectorySummary,
  createRollingClockState,
  distanceToQuadBezier,
  evalQuadBezier,
  EXPORT_ASPECT_SPECS,
  exportFrameTimeline,
  formatTrailSpeed,
  haversineKm,
  latLonToMercator0,
  MAX_TRAIL_SPEED,
  mercator0ToLatLon,
  MIN_TRAIL_SPEED,
  resolveExportDimensions,
  sampleCinematicCamera,
  sampleTrajectoryAt,
  sampleTrajectoryTimestamp,
  sliceQuadBezier,
  sliderFromSpeed,
  speedFromSlider,
  stepRollingClock,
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
  assert.equal(last.isOutro, false);
  assert.equal(last.snap.finished, true);
  assert.ok(last.arrivalElapsedMs > 1000);
});

test("exportFrameTimeline sequences animation, hold tail, and ending summary outro cleanly", () => {
  const pts = [
    makePt("s0", Date.UTC(2024, 2, 10) / 1000, 31.23, 121.47, "中国 · 上海市 | Shanghai, China"),
    makePt("s1", Date.UTC(2025, 7, 18) / 1000, 35.67, 139.65, "日本 · 东京 | Tokyo, Japan"),
    makePt("s2", Date.UTC(2026, 0, 5) / 1000, 39.90, 116.40, "中国 · 北京市 | Beijing, China"),
  ];
  const traj = buildGeoTrajectory(pts);
  const fps = 30;
  const totalFrames = 300; // 10s total: ~6.0s anim + 0.8s hold + 3.2s outro

  const start = exportFrameTimeline(traj, 0, totalFrames, fps, 0.8, 3.2);
  assert.equal(start.isOutro, false);
  assert.equal(start.outroProgress, 0);
  assert.equal(start.currentTimestamp, pts[0]!.taken_at);

  // Mid-animation timestamp interpolates smoothly between start and end years
  const mid = exportFrameTimeline(traj, 90, totalFrames, fps, 0.8, 3.2);
  assert.equal(mid.isOutro, false);
  assert.ok(mid.currentTimestamp > pts[0]!.taken_at && mid.currentTimestamp < pts[2]!.taken_at);

  // Hold tail sits cleanly between animation and outro
  const hold = exportFrameTimeline(traj, 190, totalFrames, fps, 0.8, 3.2);
  assert.equal(hold.isHoldTail, true);
  assert.equal(hold.isOutro, false);
  assert.equal(hold.snap.finished, true);

  // Outro ramps smoothly from 0 to 1
  const outroStart = exportFrameTimeline(traj, 204, totalFrames, fps, 0.8, 3.2);
  assert.equal(outroStart.isOutro, true);
  assert.equal(outroStart.isHoldTail, false);
  assert.equal(outroStart.outroProgress, 0);

  const outroEnd = exportFrameTimeline(traj, totalFrames - 1, totalFrames, fps, 0.8, 3.2);
  assert.equal(outroEnd.isOutro, true);
  assert.equal(outroEnd.outroProgress, 1);
});

test("rolling clock tracker smoothly rolls changed digits and settles cleanly", () => {
  const t1 = Date.UTC(2024, 11, 31, 12, 0) / 1000;
  const t2 = Date.UTC(2025, 0, 1, 12, 0) / 1000;
  const clock = createRollingClockState(t1);
  assert.equal(clock.parts.year, 2024);
  assert.equal(clock.reels[3]!.toDigit, 4);
  assert.equal(clock.reels[3]!.progress, 1);

  // Step forward across new year boundary (2024-12-31 -> 2025-01-01)
  stepRollingClock(clock, t2, 0.05);
  assert.equal(clock.parts.year, 2025);
  assert.equal(clock.reels[3]!.fromDigit, 4);
  assert.equal(clock.reels[3]!.toDigit, 5);
  assert.equal(clock.reels[3]!.direction, 1);
  assert.ok(clock.reels[3]!.progress > 0 && clock.reels[3]!.progress < 1);

  // Unchanged year digits ("2", "0", "2") stay settled at progress 1
  assert.equal(clock.reels[0]!.progress, 1);
  assert.equal(clock.reels[1]!.progress, 1);
  assert.equal(clock.reels[2]!.progress, 1);

  // After sufficient elapsed time, every reel settles at progress 1
  stepRollingClock(clock, t2, 1.0);
  assert.ok(clock.reels.every((r) => r.progress === 1));
});

test("computeTrajectorySummary aggregates photos, cities, countries, span, and top corridor", () => {
  const pts: GeoMediaPoint[] = [
    { ...makePt("a1", Date.UTC(2024, 2, 10) / 1000, 31.2304, 121.4737, "中国 · 上海市 | Shanghai, China"), is_favorite: true },
    { ...makePt("a2", Date.UTC(2024, 2, 10) / 1000 + 60, 31.2306, 121.4739, "中国 · 上海市 | Shanghai, China") },
    { ...makePt("b1", Date.UTC(2024, 6, 15) / 1000, 39.9042, 116.4074, "中国 · 北京市 | Beijing, China"), media_type: "video" },
    { ...makePt("a3", Date.UTC(2025, 0, 20) / 1000, 31.2302, 121.4735, "中国 · 上海市 | Shanghai, China") },
    { ...makePt("c1", Date.UTC(2026, 3, 2) / 1000, 35.6762, 139.6503, "日本 · 东京 | Tokyo, Japan"), is_favorite: true },
  ];
  const traj = buildGeoTrajectory(pts);
  const summaryZh = computeTrajectorySummary(traj, "zh");
  const summaryEn = computeTrajectorySummary(traj, "en");

  assert.equal(summaryZh.totalItems, 5);
  assert.equal(summaryZh.photoCount, 4);
  assert.equal(summaryZh.videoCount, 1);
  assert.equal(summaryZh.cityCount, 3);
  assert.equal(summaryZh.hasNamedCities, true);
  assert.equal(summaryZh.countryCount, 2);
  assert.equal(summaryZh.yearCount, 3);
  assert.ok(summaryZh.spanDays > 700);
  assert.equal(summaryZh.topCities[0]!.label, "上海市");
  assert.equal(summaryZh.topCities[0]!.count, 3);
  assert.equal(summaryEn.topCities[0]!.label, "Shanghai");
  assert.equal(summaryZh.topCorridor?.passes, 2);
  assert.ok(summaryZh.highlightMediaIds.length >= 3);

  // Interpolated timestamp helper sanity check
  const midSnap = sampleTrajectoryAt(traj, traj.totalDurationMs * 0.5);
  const ts = sampleTrajectoryTimestamp(traj, midSnap);
  assert.ok(ts >= traj.startTime && ts <= traj.endTime);
});

test("all video export aspect ratios resolve to H.264-friendly dimensions divisible by 8", () => {
  for (const spec of EXPORT_ASPECT_SPECS) {
    for (const q of ["720p", "1080p"] as const) {
      const { width, height } = resolveExportDimensions(spec.id, q);
      assert.equal(width % 8, 0, `${spec.id} ${q} width ${width} must be divisible by 8`);
      assert.equal(height % 8, 0, `${spec.id} ${q} height ${height} must be divisible by 8`);
      assert.ok(width <= 2560 && height <= 1920);
    }
  }
});

test("cinematic camera zooms in on stops, pulls back mid-flight, and sweeps to overview at finale", () => {
  // Mercator round-trip precision
  const m = latLonToMercator0(35.0116, 135.7681);
  const back = mercator0ToLatLon(m.x, m.y);
  assert.ok(Math.abs(back.lat - 35.0116) < 1e-6);
  assert.ok(Math.abs(back.lon - 135.7681) < 1e-6);

  const pts = [
    makePt("c0", 1000, 31.2304, 121.4737, "上海"),
    makePt("c1", 2000, 39.9042, 116.4074, "北京"),
    makePt("c2", 3000, 35.6762, 139.6503, "东京"),
  ];
  const traj = buildGeoTrajectory(pts);
  // Test on a 9:16 portrait iPhone viewport (1080x1920)
  const overview = computeOverviewCamera(traj.stops, 1080, 1920, 18);
  const atStop1 = sampleCinematicCamera(traj, timeMsForStop(traj, 1) + 120, 0, 1080, 1920, 18);
  const midLeg0 = sampleCinematicCamera(
    traj,
    timeMsForStop(traj, 1) - traj.legs[0]!.travelDurationMs * 0.5,
    0,
    1080,
    1920,
    18,
  );
  const atFinale = sampleCinematicCamera(traj, traj.totalDurationMs, 1, 1080, 1920, 18);

  // Stop close-up zooms significantly closer than overview for dramatic portrait framing
  assert.ok(atStop1.zoom > overview.zoom + 1.0);
  // Mid-flight arc pulls back relative to stop close-up
  assert.ok(midLeg0.zoom < atStop1.zoom);
  // Finale pullback converges cleanly to full overview
  assert.ok(Math.abs(atFinale.zoom - overview.zoom) < 1e-6);
  assert.ok(Math.abs(atFinale.lat - overview.lat) < 1e-4);
  assert.ok(Math.abs(atFinale.lon - overview.lon) < 1e-4);
});
