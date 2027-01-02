import type { GeoMediaPoint } from "./api.ts";
import { projectDisplayCoord } from "./geoCoord.ts";

export type TrajectoryOverlapMode = "both" | "depth" | "width";

export interface TrajectoryStop {
  index: number;
  id: string;
  /** Display latitude in the active map's CRS (GCJ-02 or WGS-84). */
  lat: number;
  /** Display longitude in the active map's CRS (GCJ-02 or WGS-84). */
  lon: number;
  /** Original WGS-84 centroid latitude. */
  rawLat: number;
  /** Original WGS-84 centroid longitude. */
  rawLon: number;
  firstTakenAt: number;
  lastTakenAt: number;
  cover: GeoMediaPoint;
  items: GeoMediaPoint[];
  locationName: string | null;
  /** Spatial place hub ID shared across revisits to the same area. */
  placeId: number;
  /** 1-based visit count to this place hub up to and including this stop. */
  visitNumber: number;
}

export interface TrajectoryLeg {
  index: number;
  fromStopIndex: number;
  toStopIndex: number;
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
  distanceKm: number;
  departedAt: number;
  arrivedAt: number;
  /** Undirected corridor ID shared by repeated / back-and-forth routes. */
  corridorId: number;
  /** 1-based cumulative traversal count on this corridor up to this leg. */
  passIndex: number;
  /** Total traversals on this corridor across the entire history. */
  corridorTotalPasses: number;
  /** Canonical travel duration in ms at 1x speed. */
  travelDurationMs: number;
  /** Canonical arrival animation dwell in ms at 1x speed. */
  dwellDurationMs: number;
}

export interface TrajectoryCorridor {
  id: number;
  startLat: number;
  startLon: number;
  endLat: number;
  endLon: number;
  rawStartLat: number;
  rawStartLon: number;
  rawEndLat: number;
  rawEndLon: number;
  distanceKm: number;
  totalPasses: number;
  legIndices: number[];
  labelA: string | null;
  labelB: string | null;
}

export interface GeoTrajectory {
  stops: TrajectoryStop[];
  legs: TrajectoryLeg[];
  corridors: TrajectoryCorridor[];
  maxCorridorPasses: number;
  totalDistanceKm: number;
  startTime: number;
  endTime: number;
  /** Cumulative timeline end time (ms at 1x speed) for each leg, length === legs.length. */
  legEndMs: number[];
  /** Total playback duration in ms at 1x speed. */
  totalDurationMs: number;
}

export interface TrajectoryPlaybackSnapshot {
  /** Index of the stop most recently arrived at (or 0 before first leg finishes). */
  currentStopIndex: number;
  /** Number of fully completed legs (`0..=legs.length`). */
  completedLegs: number;
  /** Index of the leg currently being traversed, or `null` during arrival dwell / idle. */
  activeLegIndex: number | null;
  /** Eased travel progress `0..1` along `activeLegIndex` (`0` when not traveling). */
  activeLegProgress: number;
  /** Arrival dwell progress `0..1` at `currentStopIndex` (`null` while traveling). */
  arrivalProgress: number | null;
  /** Overall normalized progress `0..1`. */
  normalizedProgress: number;
  /** Whether playback has reached the very end. */
  finished: boolean;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface QuadBezier {
  p0: Point2D;
  cp: Point2D;
  p1: Point2D;
}

export interface OverlapStrokeStyle {
  lineWidth: number;
  alpha: number;
  /** Normalized heat/intensity in `0..1` used to deepen or intensify stroke color. */
  intensity: number;
}

const EARTH_RADIUS_KM = 6371.0088;
const DEG_TO_RAD = Math.PI / 180;

/** Great-circle Haversine distance in kilometers between two WGS-84 coordinates. */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function easeInOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

export function easeOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return 1 - (1 - x) ** 3;
}

/**
 * Duration (ms at 1x) to traverse a leg of `distanceKm`:
 * snappy enough for smooth browsing while letting long cross-country flights sweep gracefully.
 */
export function legTravelDurationMs(distanceKm: number): number {
  const d = Math.max(0, distanceKm);
  return Math.round(Math.max(260, Math.min(720, 260 + Math.log10(d + 1) * 145)));
}

const INITIAL_STOP_DWELL_MS = 300;
const ARRIVAL_DWELL_MS = 340;

export const MIN_TRAIL_SPEED = 0.5;
export const MAX_TRAIL_SPEED = 64;

/**
 * Map a normalized `[0, 1]` slider value logarithmically to playback speed (`0.5×` – `64×`),
 * snapping to clean human-readable increments across both slow and ultra-fast ranges.
 */
export function speedFromSlider(pos01: number): number {
  const t = Math.max(0, Math.min(1, pos01));
  const raw = MIN_TRAIL_SPEED * (MAX_TRAIL_SPEED / MIN_TRAIL_SPEED) ** t;
  if (raw < 2) return Math.round(raw * 10) / 10;
  if (raw < 10) return Math.round(raw * 2) / 2;
  return Math.min(MAX_TRAIL_SPEED, Math.round(raw));
}

/** Inverse mapping of `speedFromSlider`: playback speed -> normalized `[0, 1]` slider value. */
export function sliderFromSpeed(speed: number): number {
  const clamped = Math.max(MIN_TRAIL_SPEED, Math.min(MAX_TRAIL_SPEED, speed));
  return Math.log(clamped / MIN_TRAIL_SPEED) / Math.log(MAX_TRAIL_SPEED / MIN_TRAIL_SPEED);
}

/** Compact formatted label for a playback speed (e.g. `0.5×`, `1×`, `2.5×`, `32×`). */
export function formatTrailSpeed(speed: number): string {
  const rounded = speed < 10 ? Math.round(speed * 10) / 10 : Math.round(speed);
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}×`;
}

export interface ExportFrameState {
  timeMs: number;
  snap: TrajectoryPlaybackSnapshot;
  /** Video clock elapsed ms (`frameIndex / fps * 1000`). */
  videoElapsedMs: number;
  /** Video-clock ms elapsed since `snap.currentStopIndex` was arrived at (for deterministic ripples/cards). */
  arrivalElapsedMs: number;
  /** True during the final hold period at the end of the exported video. */
  isHoldTail: boolean;
}

/**
 * Deterministically map an offline export frame (`0..totalFrames-1`) onto the trajectory timeline
 * with an optional final hold tail so the complete stacked route stays visible at the end.
 */
export function exportFrameTimeline(
  trajectory: GeoTrajectory,
  frameIndex: number,
  totalFrames: number,
  fps: number,
  holdSec = 1.5,
): ExportFrameState {
  const safeTotal = Math.max(1, totalFrames);
  const f = Math.max(0, Math.min(safeTotal - 1, frameIndex));
  const safeFps = Math.max(1, fps);
  const videoElapsedMs = (f / safeFps) * 1000;

  const maxHoldFrames = Math.floor(safeTotal * 0.25);
  const holdFrames = Math.min(maxHoldFrames, Math.max(0, Math.round(holdSec * safeFps)));
  const animFrames = Math.max(1, safeTotal - holdFrames);
  const isHoldTail = f >= animFrames;
  const animDurationMs = (animFrames / safeFps) * 1000;

  const ratio = animFrames <= 1 ? 1 : Math.min(1, f / (animFrames - 1));
  const timeMs = ratio * trajectory.totalDurationMs;
  const snap = sampleTrajectoryAt(trajectory, timeMs);

  let arrivalElapsedMs = videoElapsedMs;
  if (trajectory.totalDurationMs > 0 && snap.currentStopIndex > 0) {
    const arriveTimeMs = timeMsForStop(trajectory, snap.currentStopIndex);
    const arriveVideoMs = (arriveTimeMs / trajectory.totalDurationMs) * animDurationMs;
    arrivalElapsedMs = Math.max(0, videoElapsedMs - arriveVideoMs);
  }

  return {
    timeMs,
    snap,
    videoElapsedMs,
    arrivalElapsedMs,
    isHoldTail,
  };
}

export interface BuildTrajectoryOptions {
  /** Merge consecutive photos within this distance (km) into one chronological stop. Default 0.25 km. */
  stopMergeRadiusKm?: number;
  /** Group non-consecutive stops within this distance (km) into the same Place Hub for revisit counting. Default 1.5 km. */
  placeHubRadiusKm?: number;
  /** Project display coordinates into GCJ-02 (China tiles) when true. */
  useGcj02?: boolean;
}

interface InternalStop {
  anchorLat: number;
  anchorLon: number;
  sumLat: number;
  sumLon: number;
  sumRawLat: number;
  sumRawLon: number;
  items: GeoMediaPoint[];
}

interface InternalPlaceHub {
  id: number;
  rawLat: number;
  rawLon: number;
  sumRawLat: number;
  sumRawLon: number;
  visits: number;
}

/**
 * Build a chronological trajectory of stops, directed travel legs, and undirected repeated corridors.
 * Consecutive photos within `stopMergeRadiusKm` merge into a single stay/stop so GPS jitter inside
 * one venue does not create noisy scribbles, while later returns to the same area create new stops
 * and increment the shared corridor's pass count.
 */
export function buildGeoTrajectory(
  points: GeoMediaPoint[],
  options: BuildTrajectoryOptions = {},
): GeoTrajectory {
  const stopMergeRadiusKm = options.stopMergeRadiusKm ?? 0.25;
  const placeHubRadiusKm = options.placeHubRadiusKm ?? 1.5;
  const useGcj02 = options.useGcj02 ?? false;

  if (points.length === 0) {
    return {
      stops: [],
      legs: [],
      corridors: [],
      maxCorridorPasses: 0,
      totalDistanceKm: 0,
      startTime: 0,
      endTime: 0,
      legEndMs: [],
      totalDurationMs: 0,
    };
  }

  // Sort chronologically ascending (oldest -> newest), breaking equal-timestamp ties deterministically.
  const sorted = [...points].sort((a, b) => a.taken_at - b.taken_at || a.id.localeCompare(b.id));

  const internalStops: InternalStop[] = [];
  for (const pt of sorted) {
    const [dLat, dLon] = projectDisplayCoord(pt.gps_lat, pt.gps_lon, useGcj02);
    const cur = internalStops[internalStops.length - 1];
    if (cur) {
      const n = cur.items.length;
      const curRawLat = cur.sumRawLat / n;
      const curRawLon = cur.sumRawLon / n;
      // Check against both current centroid and opening anchor so a long slow walk does not drift infinitely.
      const distCentroid = haversineKm(curRawLat, curRawLon, pt.gps_lat, pt.gps_lon);
      const distAnchor = haversineKm(cur.anchorLat, cur.anchorLon, pt.gps_lat, pt.gps_lon);
      if (distCentroid <= stopMergeRadiusKm && distAnchor <= stopMergeRadiusKm * 2) {
        cur.items.push(pt);
        cur.sumLat += dLat;
        cur.sumLon += dLon;
        cur.sumRawLat += pt.gps_lat;
        cur.sumRawLon += pt.gps_lon;
        continue;
      }
    }
    internalStops.push({
      anchorLat: pt.gps_lat,
      anchorLon: pt.gps_lon,
      sumLat: dLat,
      sumLon: dLon,
      sumRawLat: pt.gps_lat,
      sumRawLon: pt.gps_lon,
      items: [pt],
    });
  }

  // Materialize stops and assign spatial place hubs for revisit counting.
  const hubs: InternalPlaceHub[] = [];
  const stops: TrajectoryStop[] = new Array(internalStops.length);

  for (let i = 0; i < internalStops.length; i++) {
    const s = internalStops[i]!;
    const n = s.items.length;
    const rawLat = s.sumRawLat / n;
    const rawLon = s.sumRawLon / n;
    const lat = s.sumLat / n;
    const lon = s.sumLon / n;

    let bestHub: InternalPlaceHub | null = null;
    let bestHubDist = placeHubRadiusKm;
    for (const h of hubs) {
      const d = haversineKm(h.rawLat, h.rawLon, rawLat, rawLon);
      if (d <= bestHubDist) {
        bestHubDist = d;
        bestHub = h;
      }
    }
    if (bestHub) {
      bestHub.visits += 1;
      bestHub.sumRawLat += rawLat;
      bestHub.sumRawLon += rawLon;
      bestHub.rawLat = bestHub.sumRawLat / bestHub.visits;
      bestHub.rawLon = bestHub.sumRawLon / bestHub.visits;
    } else {
      bestHub = {
        id: hubs.length,
        rawLat,
        rawLon,
        sumRawLat: rawLat,
        sumRawLon: rawLon,
        visits: 1,
      };
      hubs.push(bestHub);
    }

    const cover =
      s.items.find((x) => x.is_favorite && x.media_type !== "audio") ??
      s.items.find((x) => x.media_type !== "audio") ??
      s.items[0]!;
    const locationName = s.items.find((x) => Boolean(x.location_name?.trim()))?.location_name ?? null;

    stops[i] = {
      index: i,
      id: `stop:${i}:${cover.id}`,
      lat,
      lon,
      rawLat,
      rawLon,
      firstTakenAt: s.items[0]!.taken_at,
      lastTakenAt: s.items[n - 1]!.taken_at,
      cover,
      items: s.items,
      locationName,
      placeId: bestHub.id,
      visitNumber: bestHub.visits,
    };
  }

  // Build chronological legs and match undirected repeated corridors with distance-adaptive tolerance.
  const corridors: TrajectoryCorridor[] = [];
  const legs: TrajectoryLeg[] = [];
  const legEndMs: number[] = [];
  let totalDistanceKm = 0;
  let elapsedMs = stops.length > 0 ? INITIAL_STOP_DWELL_MS : 0;

  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    const distKm = haversineKm(a.rawLat, a.rawLon, b.rawLat, b.rawLon);
    totalDistanceKm += distKm;

    let matched: TrajectoryCorridor | null = null;
    for (const c of corridors) {
      const refDist = Math.max(distKm, c.distanceKm);
      const tolKm = Math.max(0.35, Math.min(35, refDist * 0.14));
      if (Math.abs(distKm - c.distanceKm) > tolKm * 2.2) continue;

      const forwardMatch =
        haversineKm(a.rawLat, a.rawLon, c.rawStartLat, c.rawStartLon) <= tolKm &&
        haversineKm(b.rawLat, b.rawLon, c.rawEndLat, c.rawEndLon) <= tolKm;
      const reverseMatch =
        !forwardMatch &&
        haversineKm(a.rawLat, a.rawLon, c.rawEndLat, c.rawEndLon) <= tolKm &&
        haversineKm(b.rawLat, b.rawLon, c.rawStartLat, c.rawStartLon) <= tolKm;

      if (forwardMatch || reverseMatch) {
        matched = c;
        break;
      }
    }

    if (!matched) {
      // Canonicalize corridor start/end order so opposite-direction passes share consistent labels & geometry.
      const aFirst = a.rawLon < b.rawLon || (a.rawLon === b.rawLon && a.rawLat <= b.rawLat);
      const s0 = aFirst ? a : b;
      const s1 = aFirst ? b : a;
      matched = {
        id: corridors.length,
        startLat: s0.lat,
        startLon: s0.lon,
        endLat: s1.lat,
        endLon: s1.lon,
        rawStartLat: s0.rawLat,
        rawStartLon: s0.rawLon,
        rawEndLat: s1.rawLat,
        rawEndLon: s1.rawLon,
        distanceKm: distKm,
        totalPasses: 0,
        legIndices: [],
        labelA: s0.locationName,
        labelB: s1.locationName,
      };
      corridors.push(matched);
    }

    matched.totalPasses += 1;
    matched.legIndices.push(i);
    if (!matched.labelA && a.locationName) matched.labelA = a.locationName;
    if (!matched.labelB && b.locationName) matched.labelB = b.locationName;

    const travelDurationMs = legTravelDurationMs(distKm);
    const dwellDurationMs = ARRIVAL_DWELL_MS;
    elapsedMs += travelDurationMs + dwellDurationMs;
    legEndMs.push(elapsedMs);

    legs.push({
      index: i,
      fromStopIndex: i,
      toStopIndex: i + 1,
      fromLat: a.lat,
      fromLon: a.lon,
      toLat: b.lat,
      toLon: b.lon,
      distanceKm: distKm,
      departedAt: a.lastTakenAt,
      arrivedAt: b.firstTakenAt,
      corridorId: matched.id,
      passIndex: matched.totalPasses,
      corridorTotalPasses: matched.totalPasses,
      travelDurationMs,
      dwellDurationMs,
    });
  }

  let maxCorridorPasses = 0;
  for (const c of corridors) {
    if (c.totalPasses > maxCorridorPasses) maxCorridorPasses = c.totalPasses;
  }
  for (const leg of legs) {
    leg.corridorTotalPasses = corridors[leg.corridorId]!.totalPasses;
  }

  return {
    stops,
    legs,
    corridors,
    maxCorridorPasses,
    totalDistanceKm,
    startTime: sorted[0]!.taken_at,
    endTime: sorted[sorted.length - 1]!.taken_at,
    legEndMs,
    totalDurationMs: elapsedMs,
  };
}

/**
 * Sample the continuous playback timeline at `timeMs` (`0..totalDurationMs`).
 */
export function sampleTrajectoryAt(
  trajectory: GeoTrajectory,
  timeMs: number,
): TrajectoryPlaybackSnapshot {
  const { stops, legs, legEndMs, totalDurationMs } = trajectory;
  if (stops.length === 0) {
    return {
      currentStopIndex: 0,
      completedLegs: 0,
      activeLegIndex: null,
      activeLegProgress: 0,
      arrivalProgress: null,
      normalizedProgress: 0,
      finished: true,
    };
  }
  if (legs.length === 0 || totalDurationMs <= 0) {
    const t = totalDurationMs > 0 ? Math.max(0, Math.min(1, timeMs / totalDurationMs)) : 1;
    return {
      currentStopIndex: 0,
      completedLegs: 0,
      activeLegIndex: null,
      activeLegProgress: 0,
      arrivalProgress: t,
      normalizedProgress: t,
      finished: timeMs >= totalDurationMs,
    };
  }

  const clamped = Math.max(0, Math.min(totalDurationMs, timeMs));
  const normalizedProgress = clamped / totalDurationMs;

  if (clamped < INITIAL_STOP_DWELL_MS) {
    return {
      currentStopIndex: 0,
      completedLegs: 0,
      activeLegIndex: null,
      activeLegProgress: 0,
      arrivalProgress: clamped / INITIAL_STOP_DWELL_MS,
      normalizedProgress,
      finished: false,
    };
  }

  if (clamped >= totalDurationMs) {
    return {
      currentStopIndex: stops.length - 1,
      completedLegs: legs.length,
      activeLegIndex: null,
      activeLegProgress: 0,
      arrivalProgress: 1,
      normalizedProgress: 1,
      finished: true,
    };
  }

  // Binary search for the first leg whose end time exceeds `clamped`.
  let lo = 0;
  let hi = legs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (legEndMs[mid]! <= clamped) lo = mid + 1;
    else hi = mid;
  }

  const leg = legs[lo]!;
  const prevEnd = lo === 0 ? INITIAL_STOP_DWELL_MS : legEndMs[lo - 1]!;
  const localMs = clamped - prevEnd;

  if (localMs < leg.travelDurationMs) {
    return {
      currentStopIndex: leg.fromStopIndex,
      completedLegs: lo,
      activeLegIndex: lo,
      activeLegProgress: easeInOutCubic(localMs / leg.travelDurationMs),
      arrivalProgress: null,
      normalizedProgress,
      finished: false,
    };
  }

  const dwellElapsed = localMs - leg.travelDurationMs;
  return {
    currentStopIndex: leg.toStopIndex,
    completedLegs: lo + 1,
    activeLegIndex: null,
    activeLegProgress: 0,
    arrivalProgress: Math.max(0, Math.min(1, dwellElapsed / leg.dwellDurationMs)),
    normalizedProgress,
    finished: false,
  };
}

/** Return the exact timeline timestamp (ms) at the start of arrival at `stopIndex`. */
export function timeMsForStop(trajectory: GeoTrajectory, stopIndex: number): number {
  if (trajectory.stops.length === 0) return 0;
  const clamped = Math.max(0, Math.min(trajectory.stops.length - 1, stopIndex));
  if (clamped === 0) return 0;
  const leg = trajectory.legs[clamped - 1]!;
  const end = trajectory.legEndMs[clamped - 1]!;
  // Jump right to arrival moment so the arrival ripple & card trigger cleanly!
  return Math.max(0, end - leg.dwellDurationMs);
}

/**
 * Compute a canonicalized quadratic Bezier curve between two screen-space points.
 * Because the perpendicular bend direction is canonicalized by endpoint order, `A -> B` and `B -> A`
 * share the exact same geometric arc so repeated back-and-forth routes stack cleanly on top of each other.
 */
export function computeCanonicalArc(from: Point2D, to: Point2D): QuadBezier {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  const mx = (from.x + to.x) * 0.5;
  const my = (from.y + to.y) * 0.5;

  if (len < 20) {
    return { p0: from, cp: { x: mx, y: my }, p1: to };
  }

  // Canonical orientation: always point from left-most (or top-most) endpoint to right-most (or bottom-most).
  const fromFirst = from.x < to.x || (from.x === to.x && from.y <= to.y);
  const cdx = fromFirst ? dx : -dx;
  const cdy = fromFirst ? dy : -dy;

  // Perpendicular normal that arches gracefully upward (northward on screen) for east-west paths.
  const nx = cdy / len;
  const ny = -cdx / len;
  const ramp = Math.min(1, (len - 20) / 40);
  const bulge = Math.min(len * 0.14, 88) * ramp;

  return {
    p0: from,
    cp: { x: mx + nx * bulge, y: my + ny * bulge },
    p1: to,
  };
}

/** Evaluate point and tangent angle along a quadratic Bezier at `t` (`0..1`). */
export function evalQuadBezier(arc: QuadBezier, t: number): { point: Point2D; angle: number } {
  const u = 1 - t;
  const x = u * u * arc.p0.x + 2 * u * t * arc.cp.x + t * t * arc.p1.x;
  const y = u * u * arc.p0.y + 2 * u * t * arc.cp.y + t * t * arc.p1.y;
  const tx = 2 * u * (arc.cp.x - arc.p0.x) + 2 * t * (arc.p1.x - arc.cp.x);
  const ty = 2 * u * (arc.cp.y - arc.p0.y) + 2 * t * (arc.p1.y - arc.cp.y);
  return { point: { x, y }, angle: Math.atan2(ty, tx) };
}

/**
 * Exact De Casteljau sub-curve of a quadratic Bezier over `[t0, t1]` (`0 <= t0 <= t1 <= 1`).
 */
export function sliceQuadBezier(arc: QuadBezier, t0: number, t1: number): QuadBezier {
  const a = Math.max(0, Math.min(1, t0));
  const b = Math.max(a, Math.min(1, t1));
  const lerp = (u: Point2D, v: Point2D, k: number): Point2D => ({
    x: u.x + (v.x - u.x) * k,
    y: u.y + (v.y - u.y) * k,
  });

  // First cut [0, b]
  const q0 = lerp(arc.p0, arc.cp, b);
  const q1 = lerp(arc.cp, arc.p1, b);
  const endPt = lerp(q0, q1, b);
  if (a <= 0 || b <= 0) {
    return { p0: arc.p0, cp: q0, p1: endPt };
  }
  // Then cut [a/b, 1] of [p0, q0, endPt]
  const s = a / b;
  const r0 = lerp(arc.p0, q0, s);
  const r1 = lerp(q0, endPt, s);
  const startPt = lerp(r0, r1, s);
  return { p0: startPt, cp: r1, p1: endPt };
}

/** Approximate minimum pixel distance from point `p` to a quadratic Bezier curve. */
export function distanceToQuadBezier(p: Point2D, arc: QuadBezier, samples = 14): number {
  let minD2 = Infinity;
  let prev = arc.p0;
  for (let i = 1; i <= samples; i++) {
    const cur = evalQuadBezier(arc, i / samples).point;
    const vx = cur.x - prev.x;
    const vy = cur.y - prev.y;
    const len2 = vx * vx + vy * vy;
    let t = 0;
    if (len2 > 1e-6) {
      t = Math.max(0, Math.min(1, ((p.x - prev.x) * vx + (p.y - prev.y) * vy) / len2));
    }
    const projX = prev.x + t * vx;
    const projY = prev.y + t * vy;
    const d2 = (p.x - projX) ** 2 + (p.y - projY) ** 2;
    if (d2 < minD2) minD2 = d2;
    prev = cur;
  }
  return Math.sqrt(minD2);
}

/**
 * Compute visual stroke styling for a route corridor given its accumulated traversal count (`passes >= 1`)
 * and the selected overlap visualization mode (`both`, `depth`, or `width`).
 */
export function computeOverlapStrokeStyle(
  passes: number,
  mode: TrajectoryOverlapMode,
): OverlapStrokeStyle {
  const n = Math.max(1, passes);
  const logBoost = Math.log2(n); // 1 -> 0, 2 -> 1, 4 -> 2, 8 -> 3, 16 -> 4
  const intensity = Math.min(1, logBoost / 3.2);

  if (mode === "depth") {
    return {
      lineWidth: 2.5,
      // Per-corridor compounded alpha: crisp single line at 0.30, progressively deepening to 0.96.
      alpha: Math.min(0.96, 1 - 0.7 ** n),
      intensity,
    };
  }

  if (mode === "width") {
    return {
      // Smoothly thickens from 2.0px up to 10.5px while keeping clear constant opacity.
      lineWidth: Math.min(10.5, 2.0 + logBoost * 2.15),
      alpha: 0.78,
      intensity: Math.min(0.45, intensity * 0.45),
    };
  }

  // "both": repeated routes grow BOTH deeper in tone/opacity AND bolder in stroke width.
  return {
    lineWidth: Math.min(9.5, 1.9 + logBoost * 1.9),
    alpha: Math.min(0.95, 1 - 0.68 ** n),
    intensity,
  };
}
