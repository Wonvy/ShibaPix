import { type MapTileProvider, mapTileUrl, thumbUrl } from "./api";
import { formatDateTime, formatLocation, shortCityName } from "./format";
import {
  computeCanonicalArc,
  computeOverviewCamera,
  computeOverlapStrokeStyle,
  computeTrajectorySummary,
  createRollingClockState,
  easeOutCubic,
  evalQuadBezier,
  exportFrameTimeline,
  type GeoTrajectory,
  type Point2D,
  type QuadBezier,
  type RollingClockState,
  type RollingDigitReel,
  sampleCinematicCamera,
  sliceQuadBezier,
  stepRollingClock,
  type TrajectoryOverlapMode,
  type TrajectoryPlaybackSnapshot,
  type TrajectoryStop,
  type TrajectorySummary,
} from "./geoTrajectory";
import type { BaseLang } from "./langPack";
import { isTauri } from "./platform";

export type Rgb = [number, number, number];

export interface DrawnCorridorHit {
  corridorId: number;
  passes: number;
  arc: QuadBezier;
}

export interface DrawnStopHit {
  stopIndex: number;
  x: number;
  y: number;
  r: number;
}

export function parseCssColorRgb(raw: string): Rgb {
  const s = raw.trim();
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0]! + hex[0]!, 16),
        parseInt(hex[1]! + hex[1]!, 16),
        parseInt(hex[2]! + hex[2]!, 16),
      ];
    }
    if (hex.length >= 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
  }
  const m = s.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  return [234, 74, 100];
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

export function rgbaStr(rgb: Rgb, alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`;
}

export function formatDistanceKm(km: number): string {
  if (km < 1) return `${Math.max(1, Math.round(km * 1000))} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString()} km`;
}

export function formatShortDate(ts: number, lang: BaseLang): string {
  const d = new Date(ts * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return lang === "zh" ? `${y}/${m}/${day}` : `${y}-${m}-${day}`;
}

export interface DrawTrajectorySceneOptions {
  trajectory: GeoTrajectory;
  snap: TrajectoryPlaybackSnapshot;
  project: (lat: number, lon: number) => Point2D;
  mode: TrajectoryOverlapMode;
  baseRgb: Rgb;
  isDarkTile: boolean;
  scale?: number;
  hoveredCorridorId?: number | null;
  hoveredStopIndex?: number | null;
  ripple?: { stopIndex: number; elapsedMs: number } | null;
}

export interface DrawTrajectorySceneResult {
  corridorHits: DrawnCorridorHit[];
  stopHits: DrawnStopHit[];
  rippleActive: boolean;
  stopPoints: Point2D[];
}

/**
 * Pure Canvas2D renderer for the chronological trajectory, repeated-corridor overlap stacking,
 * traveling comet head, stop beacons, and sonar arrival ripples. Shared between live MapView
 * and offline HD MP4 video export so live preview and exported video match pixel-for-pixel.
 */
export function drawTrajectoryScene(
  ctx: CanvasRenderingContext2D,
  opts: DrawTrajectorySceneOptions,
): DrawTrajectorySceneResult {
  const {
    trajectory: traj,
    snap,
    project,
    mode,
    baseRgb,
    isDarkTile: dark,
    scale = 1,
    hoveredCorridorId: hovCorridor = null,
    hoveredStopIndex: hovStop = null,
    ripple = null,
  } = opts;

  if (traj.stops.length === 0) {
    return { corridorHits: [], stopHits: [], rippleActive: false, stopPoints: [] };
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const deepTarget: Rgb = dark ? [255, 226, 188] : [68, 12, 26];
  const casingColor = dark ? "rgba(8, 10, 14, 0.52)" : "rgba(255, 255, 255, 0.72)";

  const maxNeededStop = Math.min(
    traj.stops.length - 1,
    snap.activeLegIndex !== null ? snap.activeLegIndex + 1 : snap.currentStopIndex,
  );
  const stopPts = new Array<Point2D>(maxNeededStop + 1);
  for (let i = 0; i <= maxNeededStop; i++) {
    const s = traj.stops[i]!;
    stopPts[i] = project(s.lat, s.lon);
  }

  const corridorLegs = new Map<number, number[]>();
  for (let i = 0; i < snap.completedLegs; i++) {
    const leg = traj.legs[i]!;
    let list = corridorLegs.get(leg.corridorId);
    if (!list) {
      list = [];
      corridorLegs.set(leg.corridorId, list);
    }
    list.push(i);
  }

  const corridorHits: DrawnCorridorHit[] = [];

  if (mode === "depth") {
    for (let i = 0; i < snap.completedLegs; i++) {
      const leg = traj.legs[i]!;
      const arc = computeCanonicalArc(stopPts[leg.fromStopIndex]!, stopPts[leg.toStopIndex]!);
      const passIntensity = Math.min(1, Math.log2(leg.passIndex) / 3.2);
      const strokeRgb = mixRgb(baseRgb, deepTarget, passIntensity * (dark ? 0.28 : 0.48));
      const perPassAlpha = dark ? 0.28 : 0.26;

      ctx.beginPath();
      ctx.moveTo(arc.p0.x, arc.p0.y);
      ctx.quadraticCurveTo(arc.cp.x, arc.cp.y, arc.p1.x, arc.p1.y);
      ctx.strokeStyle = rgbaStr(strokeRgb, perPassAlpha);
      ctx.lineWidth = 2.6 * scale;
      ctx.stroke();
    }

    for (const [cid, legIdxs] of corridorLegs) {
      const repLeg = traj.legs[legIdxs[legIdxs.length - 1]!]!;
      const arc = computeCanonicalArc(stopPts[repLeg.fromStopIndex]!, stopPts[repLeg.toStopIndex]!);
      corridorHits.push({ corridorId: cid, passes: legIdxs.length, arc });
      if (hovCorridor === cid) {
        ctx.beginPath();
        ctx.moveTo(arc.p0.x, arc.p0.y);
        ctx.quadraticCurveTo(arc.cp.x, arc.cp.y, arc.p1.x, arc.p1.y);
        ctx.strokeStyle = rgbaStr(baseRgb, 0.35);
        ctx.lineWidth = 8.5 * scale;
        ctx.stroke();
        ctx.strokeStyle = rgbaStr(mixRgb(baseRgb, deepTarget, 0.45), 0.96);
        ctx.lineWidth = 3.2 * scale;
        ctx.stroke();
      }
    }
  } else {
    const sortedCorridors = [...corridorLegs.entries()].sort((a, b) => a[1].length - b[1].length);
    const branchSnapPx = 14 * scale;

    for (const [cid, legIdxs] of sortedCorridors) {
      const passes = legIdxs.length;
      const style = computeOverlapStrokeStyle(passes, mode);
      const repLeg = traj.legs[legIdxs[legIdxs.length - 1]!]!;
      const repFrom = stopPts[repLeg.fromStopIndex]!;
      const repTo = stopPts[repLeg.toStopIndex]!;
      const repArc = computeCanonicalArc(repFrom, repTo);
      corridorHits.push({ corridorId: cid, passes, arc: repArc });

      const strokeRgb = mixRgb(baseRgb, deepTarget, style.intensity * (dark ? 0.32 : 0.52));
      const isHovered = hovCorridor === cid;
      const lw = style.lineWidth * scale;

      for (let j = 0; j < legIdxs.length - 1; j++) {
        const leg = traj.legs[legIdxs[j]!]!;
        const lf = stopPts[leg.fromStopIndex]!;
        const lt = stopPts[leg.toStopIndex]!;
        const sameDir =
          Math.hypot(lf.x - repFrom.x, lf.y - repFrom.y) <= branchSnapPx &&
          Math.hypot(lt.x - repTo.x, lt.y - repTo.y) <= branchSnapPx;
        const revDir =
          !sameDir &&
          Math.hypot(lf.x - repTo.x, lf.y - repTo.y) <= branchSnapPx &&
          Math.hypot(lt.x - repFrom.x, lt.y - repFrom.y) <= branchSnapPx;
        if (sameDir || revDir) continue;
        const bArc = computeCanonicalArc(lf, lt);
        ctx.beginPath();
        ctx.moveTo(bArc.p0.x, bArc.p0.y);
        ctx.quadraticCurveTo(bArc.cp.x, bArc.cp.y, bArc.p1.x, bArc.p1.y);
        ctx.strokeStyle = rgbaStr(baseRgb, mode === "both" ? 0.34 : 0.55);
        ctx.lineWidth = 1.9 * scale;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.moveTo(repArc.p0.x, repArc.p0.y);
      ctx.quadraticCurveTo(repArc.cp.x, repArc.cp.y, repArc.p1.x, repArc.p1.y);

      if (isHovered) {
        ctx.strokeStyle = rgbaStr(baseRgb, 0.32);
        ctx.lineWidth = lw + 7 * scale;
        ctx.stroke();
      } else if (passes >= 2) {
        ctx.strokeStyle = casingColor;
        ctx.lineWidth = lw + 2.2 * scale;
        ctx.stroke();
      }

      ctx.strokeStyle = rgbaStr(strokeRgb, isHovered ? Math.min(1, style.alpha + 0.18) : style.alpha);
      ctx.lineWidth = isHovered ? lw + 1.2 * scale : lw;
      ctx.stroke();

      if (passes >= 3 && mode === "both") {
        const coreRgb = dark
          ? mixRgb(baseRgb, [255, 245, 232], 0.55)
          : mixRgb(baseRgb, [45, 6, 16], 0.55);
        ctx.strokeStyle = rgbaStr(coreRgb, dark ? 0.55 : 0.38);
        ctx.lineWidth = Math.max(1.2 * scale, lw * 0.28);
        ctx.stroke();
      }
    }
  }

  // Active traveling leg + comet tail + directional head
  if (snap.activeLegIndex !== null) {
    const leg = traj.legs[snap.activeLegIndex]!;
    const fullArc = computeCanonicalArc(stopPts[leg.fromStopIndex]!, stopPts[leg.toStopIndex]!);
    const tProg = snap.activeLegProgress;
    const partial = sliceQuadBezier(fullArc, 0, tProg);

    ctx.beginPath();
    ctx.moveTo(partial.p0.x, partial.p0.y);
    ctx.quadraticCurveTo(partial.cp.x, partial.cp.y, partial.p1.x, partial.p1.y);
    ctx.strokeStyle = rgbaStr(baseRgb, 0.24);
    ctx.lineWidth = 7 * scale;
    ctx.stroke();
    ctx.strokeStyle = rgbaStr(baseRgb, 0.92);
    ctx.lineWidth = 3 * scale;
    ctx.stroke();

    const tailStart = Math.max(0, tProg - 0.32);
    if (tProg > 0.01) {
      const tail = sliceQuadBezier(fullArc, tailStart, tProg);
      ctx.beginPath();
      ctx.moveTo(tail.p0.x, tail.p0.y);
      ctx.quadraticCurveTo(tail.cp.x, tail.cp.y, tail.p1.x, tail.p1.y);
      ctx.strokeStyle = dark
        ? "rgba(255, 255, 255, 0.82)"
        : rgbaStr(mixRgb(baseRgb, [255, 255, 255], 0.45), 0.9);
      ctx.lineWidth = 2.2 * scale;
      ctx.stroke();
    }

    const { point: head, angle } = evalQuadBezier(fullArc, tProg);
    ctx.beginPath();
    ctx.arc(head.x, head.y, 11.5 * scale, 0, Math.PI * 2);
    ctx.fillStyle = rgbaStr(baseRgb, 0.24);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(head.x, head.y, 5.5 * scale, 0, Math.PI * 2);
    ctx.fillStyle = rgbaStr(baseRgb, 1);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2 * scale;
    ctx.stroke();

    const tipDist = 11 * scale;
    ctx.save();
    ctx.translate(head.x, head.y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(tipDist, 0);
    ctx.lineTo(tipDist - 4.5 * scale, -3.2 * scale);
    ctx.lineTo(tipDist - 4.5 * scale, 3.2 * scale);
    ctx.closePath();
    ctx.fillStyle = dark ? "#ffffff" : rgbaStr(baseRgb, 0.95);
    ctx.fill();
    ctx.restore();
  }

  // Visited stop nodes
  const reachedStopCount = snap.completedLegs + 1;
  const stopHits: DrawnStopHit[] = [];

  for (let i = 0; i < reachedStopCount && i < stopPts.length; i++) {
    const pt = stopPts[i]!;
    const stop = traj.stops[i]!;
    const isCurrent = i === snap.currentStopIndex && snap.activeLegIndex === null;
    const isHovered = i === hovStop;
    const baseR = (3.6 + Math.min(2.8, Math.log2(stop.items.length + 1) * 0.68)) * scale;
    const r = isCurrent ? baseR + 2 * scale : isHovered ? baseR + 1.8 * scale : baseR;
    stopHits.push({ stopIndex: i, x: pt.x, y: pt.y, r: Math.max(10 * scale, r + 6 * scale) });

    if (isHovered || isCurrent) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + 5.5 * scale, 0, Math.PI * 2);
      ctx.fillStyle = rgbaStr(baseRgb, isCurrent ? 0.24 : 0.18);
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = isCurrent
      ? "#ffffff"
      : dark
        ? "#ffffff"
        : rgbaStr(mixRgb(baseRgb, [48, 8, 18], 0.18), 0.95);
    ctx.fill();
    ctx.strokeStyle = isCurrent
      ? rgbaStr(baseRgb, 1)
      : dark
        ? rgbaStr(baseRgb, 0.95)
        : "#ffffff";
    ctx.lineWidth = (isCurrent ? 2.6 : 1.75) * scale;
    ctx.stroke();
  }

  // Expanding dual sonar ripple arrival animation
  let rippleActive = false;
  if (ripple && ripple.stopIndex < stopPts.length) {
    const elapsed = ripple.elapsedMs / 880;
    if (elapsed >= 0 && elapsed < 1) {
      rippleActive = true;
      const pt = stopPts[ripple.stopIndex]!;

      const flashT = Math.min(1, elapsed * 1.8);
      const flashR = (6 + easeOutCubic(flashT) * 20) * scale;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, flashR, 0, Math.PI * 2);
      ctx.fillStyle = rgbaStr(baseRgb, (1 - flashT) * 0.28);
      ctx.fill();

      const p1 = easeOutCubic(elapsed);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, (7 + p1 * 38) * scale, 0, Math.PI * 2);
      ctx.strokeStyle = rgbaStr(baseRgb, (1 - p1) * 0.88);
      ctx.lineWidth = Math.max(0.8, 2.8 * (1 - p1 * 0.72)) * scale;
      ctx.stroke();

      if (elapsed > 0.18) {
        const p2 = easeOutCubic((elapsed - 0.18) / 0.82);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, (6 + p2 * 28) * scale, 0, Math.PI * 2);
        ctx.strokeStyle = dark
          ? `rgba(255, 255, 255, ${((1 - p2) * 0.7).toFixed(3)})`
          : rgbaStr(baseRgb, (1 - p2) * 0.65);
        ctx.lineWidth = Math.max(0.7, 2.1 * (1 - p2 * 0.7)) * scale;
        ctx.stroke();
      }

      const pop = Math.sin(Math.min(1, elapsed * 2.4) * Math.PI);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, (5.5 + pop * 2.4) * scale, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.strokeStyle = rgbaStr(baseRgb, 1);
      ctx.lineWidth = 2.6 * scale;
      ctx.stroke();
    }
  }

  ctx.restore();
  return { corridorHits, stopHits, rippleActive, stopPoints: stopPts };
}

/* -------------------------------------------------------------------------- */
/*  Offline HD Video Export (Web Mercator Tile Baker + Canvas HUD + Streaming) */
/* -------------------------------------------------------------------------- */

function worldPx(lat: number, lon: number, z: number): Point2D {
  const scale = 256 * 2 ** z;
  const x = ((lon + 180) / 360) * scale;
  const sinLat = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

export interface ExportViewport {
  zoom: number;
  centerWorldX: number;
  centerWorldY: number;
  width: number;
  height: number;
}

export interface CurrentMapView {
  centerLat: number;
  centerLon: number;
  zoom: number;
  viewWidth: number;
  viewHeight: number;
}

export function computeExportViewport(
  stops: TrajectoryStop[],
  width: number,
  height: number,
  maxZoom: number,
  scope: "fit" | "view",
  currentView?: CurrentMapView,
): ExportViewport {
  if (scope === "view" && currentView && currentView.viewWidth > 0 && currentView.viewHeight > 0) {
    const ratio = Math.min(width / currentView.viewWidth, height / currentView.viewHeight);
    const zoom = Math.max(1, Math.min(maxZoom, currentView.zoom + Math.log2(Math.max(0.25, ratio))));
    const center = worldPx(currentView.centerLat, currentView.centerLon, zoom);
    return { zoom, centerWorldX: center.x, centerWorldY: center.y, width, height };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of stops) {
    const p = worldPx(s.lat, s.lon, 0);
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const isPortrait = height > width * 1.05;
  const padX = width * (isPortrait ? 0.1 : 0.12);
  const padTop = height * (isPortrait ? 0.2 : 0.18);
  const padBottom = height * (isPortrait ? 0.1 : 0.12);
  const availW = Math.max(64, width - padX * 2);
  const availH = Math.max(64, height - padTop - padBottom);
  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);

  let zoom = Math.min(Math.log2(availW / spanX), Math.log2(availH / spanY));
  if (!Number.isFinite(zoom)) zoom = 12;
  zoom = Math.max(2, Math.min(Math.min(16, maxZoom), zoom));

  const scale = 2 ** zoom;
  const centerWorldX = ((minX + maxX) * 0.5) * scale;
  const centerWorldY = ((minY + maxY) * 0.5) * scale - (padTop - padBottom) * 0.5;
  return { zoom, centerWorldX, centerWorldY, width, height };
}

function projectExportPoint(vp: ExportViewport, lat: number, lon: number): Point2D {
  const p = worldPx(lat, lon, vp.zoom);
  return {
    x: p.x - vp.centerWorldX + vp.width * 0.5,
    y: p.y - vp.centerWorldY + vp.height * 0.5,
  };
}

function loadImageCrossOrigin(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function truncateCanvasText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let end = text.length;
  while (end > 1 && ctx.measureText(`${text.slice(0, end)}…`).width > maxW) {
    end -= 1;
  }
  return `${text.slice(0, end)}…`;
}

async function bakeMapBackground(
  vp: ExportViewport,
  provider: MapTileProvider,
  overlayProvider: MapTileProvider | undefined,
  maxZoom: number,
  browserTone: string | undefined,
  isDarkTile: boolean,
  attributionText: string,
  onProgress: (ratio: number) => void,
  signal?: AbortSignal,
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = vp.width;
  canvas.height = vp.height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = isDarkTile ? "#111318" : "#f1ede4";
  ctx.fillRect(0, 0, vp.width, vp.height);

  const tileZ = Math.max(1, Math.min(maxZoom, Math.round(vp.zoom + 0.35)));
  const tileScale = 2 ** (vp.zoom - tileZ);
  const tileDrawSize = 256 * tileScale;
  const maxTileIdx = 2 ** tileZ;

  const leftWorld = vp.centerWorldX - vp.width * 0.5;
  const topWorld = vp.centerWorldY - vp.height * 0.5;
  const minTx = Math.floor(leftWorld / tileDrawSize);
  const maxTx = Math.floor((leftWorld + vp.width) / tileDrawSize);
  const minTy = Math.max(0, Math.floor(topWorld / tileDrawSize));
  const maxTy = Math.min(maxTileIdx - 1, Math.floor((topWorld + vp.height) / tileDrawSize));

  const jobs: { tx: number; ty: number; wrapX: number; dx: number; dy: number }[] = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const wrapX = ((tx % maxTileIdx) + maxTileIdx) % maxTileIdx;
      jobs.push({
        tx,
        ty,
        wrapX,
        dx: tx * tileDrawSize - leftWorld,
        dy: ty * tileDrawSize - topWorld,
      });
    }
  }

  const baseTpl = mapTileUrl(provider);
  const overlayTpl = overlayProvider ? mapTileUrl(overlayProvider) : null;
  const baseImages = new Array<HTMLImageElement | null>(jobs.length).fill(null);
  const overlayImages = overlayTpl ? new Array<HTMLImageElement | null>(jobs.length).fill(null) : null;

  let done = 0;
  const totalLoads = jobs.length * (overlayTpl ? 2 : 1);

  await runPool(
    jobs,
    12,
    async (job, idx) => {
      const url = baseTpl
        .replace("{z}", String(tileZ))
        .replace("{x}", String(job.wrapX))
        .replace("{y}", String(job.ty));
      baseImages[idx] = await loadImageCrossOrigin(url);
      done += 1;
      onProgress(done / Math.max(1, totalLoads));
      if (overlayTpl && overlayImages && !signal?.aborted) {
        const oUrl = overlayTpl
          .replace("{z}", String(tileZ))
          .replace("{x}", String(job.wrapX))
          .replace("{y}", String(job.ty));
        overlayImages[idx] = await loadImageCrossOrigin(oUrl);
        done += 1;
        onProgress(done / Math.max(1, totalLoads));
      }
    },
    signal,
  );

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (!isTauri && browserTone === "map-dark-fallback") {
    ctx.filter = "invert(1) hue-rotate(180deg) saturate(0.4) brightness(0.84) contrast(0.94)";
  } else if (!isTauri && browserTone === "map-light-fallback") {
    ctx.filter = "saturate(0.48) brightness(1.03) contrast(0.94)";
  }
  for (let i = 0; i < jobs.length; i++) {
    const img = baseImages[i];
    if (!img) continue;
    const job = jobs[i]!;
    const x0 = Math.floor(job.dx);
    const y0 = Math.floor(job.dy);
    const x1 = Math.ceil(job.dx + tileDrawSize);
    const y1 = Math.ceil(job.dy + tileDrawSize);
    ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0);
  }
  ctx.restore();

  if (overlayImages) {
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    for (let i = 0; i < jobs.length; i++) {
      const img = overlayImages[i];
      if (!img) continue;
      const job = jobs[i]!;
      const x0 = Math.floor(job.dx);
      const y0 = Math.floor(job.dy);
      const x1 = Math.ceil(job.dx + tileDrawSize);
      const y1 = Math.ceil(job.dy + tileDrawSize);
      ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0);
    }
    ctx.restore();
  }

  // Subtle corner attribution
  drawMapAttribution(ctx, vp.width, vp.height, isDarkTile, attributionText);
  return canvas;
}

function drawMapAttribution(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  isDarkTile: boolean,
  attributionText: string,
): void {
  const s = Math.max(0.85, Math.min(width, height) / 900);
  ctx.save();
  ctx.font = `500 ${Math.round(11 * s)}px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif`;
  const cleanAttr = attributionText.replace(/<[^>]+>/g, "").replace(/&copy;/g, "©").trim();
  const tw = ctx.measureText(cleanAttr).width;
  const padH = 8 * s;
  const boxH = 20 * s;
  const bx = width - tw - padH * 2 - 12 * s;
  const by = height - boxH - 14 * s;
  roundRectPath(ctx, bx, by, tw + padH * 2, boxH, 6 * s);
  ctx.fillStyle = isDarkTile ? "rgba(18, 20, 24, 0.65)" : "rgba(255, 255, 255, 0.72)";
  ctx.fill();
  ctx.fillStyle = isDarkTile ? "rgba(220, 224, 232, 0.72)" : "rgba(65, 70, 80, 0.75)";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(cleanAttr, bx + padH, by + boxH * 0.5);
  ctx.restore();
}

interface TilePyramidCache {
  baseZ: number;
  zoomLevels: number[];
  baseTiles: Map<string, HTMLImageElement | null>;
  overlayTiles: Map<string, HTMLImageElement | null> | null;
}

function collectTilesForViewport(
  vp: ExportViewport,
  tileZ: number,
  out: Map<string, { z: number; x: number; y: number }>,
): void {
  const tileScale = 2 ** (vp.zoom - tileZ);
  const tileDrawSize = 256 * tileScale;
  const maxTileIdx = 2 ** tileZ;
  const leftWorld = vp.centerWorldX - vp.width * 0.5;
  const topWorld = vp.centerWorldY - vp.height * 0.5;
  const minTx = Math.floor(leftWorld / tileDrawSize) - 1;
  const maxTx = Math.floor((leftWorld + vp.width) / tileDrawSize) + 1;
  const minTy = Math.max(0, Math.floor(topWorld / tileDrawSize) - 1);
  const maxTy = Math.min(maxTileIdx - 1, Math.floor((topWorld + vp.height) / tileDrawSize) + 1);
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const wrapX = ((tx % maxTileIdx) + maxTileIdx) % maxTileIdx;
      const key = `${tileZ}/${wrapX}/${ty}`;
      if (!out.has(key)) out.set(key, { z: tileZ, x: wrapX, y: ty });
    }
  }
}

async function preloadCinematicTiles(
  trajectory: GeoTrajectory,
  width: number,
  height: number,
  provider: MapTileProvider,
  overlayProvider: MapTileProvider | undefined,
  maxZoom: number,
  onProgress: (ratio: number) => void,
  signal?: AbortSignal,
): Promise<TilePyramidCache> {
  const overview = computeOverviewCamera(trajectory.stops, width, height, maxZoom);
  const baseZ = Math.max(1, Math.min(maxZoom, Math.floor(overview.zoom + 0.35)));
  const wanted = new Map<string, { z: number; x: number; y: number }>();

  // Always cover the entire overview viewport at baseZ so no frame ever shows an empty tile
  const ovPow = 2 ** overview.zoom;
  const ovVp: ExportViewport = {
    zoom: overview.zoom,
    centerWorldX: overview.worldX0 * ovPow,
    centerWorldY: overview.worldY0 * ovPow,
    width,
    height,
  };
  collectTilesForViewport(ovVp, baseZ, wanted);

  // Sample the cinematic camera along the route to gather detail zoom levels (capped at 3 levels)
  const sampleCount = Math.min(56, Math.max(20, trajectory.stops.length * 3));
  let maxSampleZoom = overview.zoom;
  const sampledVps: ExportViewport[] = [];
  for (let i = 0; i <= sampleCount; i++) {
    const tMs = (i / sampleCount) * trajectory.totalDurationMs;
    const cam = sampleCinematicCamera(trajectory, tMs, 0, width, height, maxZoom);
    if (cam.zoom > maxSampleZoom) maxSampleZoom = cam.zoom;
    const pow = 2 ** cam.zoom;
    sampledVps.push({
      zoom: cam.zoom,
      centerWorldX: cam.worldX0 * pow,
      centerWorldY: cam.worldY0 * pow,
      width,
      height,
    });
  }

  const highZ = Math.max(baseZ, Math.min(maxZoom, Math.round(maxSampleZoom + 0.15)));
  const midZ = highZ - baseZ >= 2 ? Math.round((baseZ + highZ) * 0.5) : baseZ;
  const zoomLevels = [...new Set([baseZ, midZ, highZ])].sort((a, b) => a - b);

  for (const svp of sampledVps) {
    // Pick the closest pyramid level for each sampled camera frame
    let bestZ = baseZ;
    let bestDiff = Infinity;
    for (const zl of zoomLevels) {
      const diff = Math.abs(zl - (svp.zoom + 0.2));
      if (diff < bestDiff) {
        bestDiff = diff;
        bestZ = zl;
      }
    }
    collectTilesForViewport(svp, baseZ, wanted);
    if (bestZ !== baseZ) {
      collectTilesForViewport(svp, bestZ, wanted);
    }
  }

  const jobs = [...wanted.entries()];
  const baseTpl = mapTileUrl(provider);
  const overlayTpl = overlayProvider ? mapTileUrl(overlayProvider) : null;
  const baseTiles = new Map<string, HTMLImageElement | null>();
  const overlayTiles = overlayTpl ? new Map<string, HTMLImageElement | null>() : null;

  let done = 0;
  const totalLoads = jobs.length * (overlayTpl ? 2 : 1);

  await runPool(
    jobs,
    12,
    async ([key, tile]) => {
      const url = baseTpl
        .replace("{z}", String(tile.z))
        .replace("{x}", String(tile.x))
        .replace("{y}", String(tile.y));
      baseTiles.set(key, await loadImageCrossOrigin(url));
      done += 1;
      onProgress(done / Math.max(1, totalLoads));
      if (overlayTpl && overlayTiles && !signal?.aborted) {
        const oUrl = overlayTpl
          .replace("{z}", String(tile.z))
          .replace("{x}", String(tile.x))
          .replace("{y}", String(tile.y));
        overlayTiles.set(key, await loadImageCrossOrigin(oUrl));
        done += 1;
        onProgress(done / Math.max(1, totalLoads));
      }
    },
    signal,
  );

  return { baseZ, zoomLevels, baseTiles, overlayTiles };
}

function drawTileLayerForZoom(
  ctx: CanvasRenderingContext2D,
  vp: ExportViewport,
  tileZ: number,
  tiles: Map<string, HTMLImageElement | null>,
): void {
  const tileScale = 2 ** (vp.zoom - tileZ);
  const tileDrawSize = 256 * tileScale;
  const maxTileIdx = 2 ** tileZ;
  const leftWorld = vp.centerWorldX - vp.width * 0.5;
  const topWorld = vp.centerWorldY - vp.height * 0.5;
  const minTx = Math.floor(leftWorld / tileDrawSize);
  const maxTx = Math.floor((leftWorld + vp.width) / tileDrawSize);
  const minTy = Math.max(0, Math.floor(topWorld / tileDrawSize));
  const maxTy = Math.min(maxTileIdx - 1, Math.floor((topWorld + vp.height) / tileDrawSize));

  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const wrapX = ((tx % maxTileIdx) + maxTileIdx) % maxTileIdx;
      const img = tiles.get(`${tileZ}/${wrapX}/${ty}`);
      if (!img) continue;
      const dx = tx * tileDrawSize - leftWorld;
      const dy = ty * tileDrawSize - topWorld;
      const x0 = Math.floor(dx);
      const y0 = Math.floor(dy);
      const x1 = Math.ceil(dx + tileDrawSize);
      const y1 = Math.ceil(dy + tileDrawSize);
      ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0);
    }
  }
}

function drawTiledMapFrame(
  ctx: CanvasRenderingContext2D,
  vp: ExportViewport,
  pyramid: TilePyramidCache,
  isDarkTile: boolean,
  browserTone: string | undefined,
  attributionText: string,
): void {
  ctx.fillStyle = isDarkTile ? "#111318" : "#f1ede4";
  ctx.fillRect(0, 0, vp.width, vp.height);

  // Pick sharpest preloaded level suited for current fractional zoom
  let activeZ = pyramid.baseZ;
  let bestDiff = Infinity;
  for (const zl of pyramid.zoomLevels) {
    const diff = Math.abs(zl - (vp.zoom + 0.2));
    if (diff < bestDiff) {
      bestDiff = diff;
      activeZ = zl;
    }
  }

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (!isTauri && browserTone === "map-dark-fallback") {
    ctx.filter = "invert(1) hue-rotate(180deg) saturate(0.4) brightness(0.84) contrast(0.94)";
  } else if (!isTauri && browserTone === "map-light-fallback") {
    ctx.filter = "saturate(0.48) brightness(1.03) contrast(0.94)";
  }
  drawTileLayerForZoom(ctx, vp, pyramid.baseZ, pyramid.baseTiles);
  if (activeZ !== pyramid.baseZ) {
    drawTileLayerForZoom(ctx, vp, activeZ, pyramid.baseTiles);
  }
  ctx.restore();

  if (pyramid.overlayTiles) {
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    drawTileLayerForZoom(ctx, vp, pyramid.baseZ, pyramid.overlayTiles);
    if (activeZ !== pyramid.baseZ) {
      drawTileLayerForZoom(ctx, vp, activeZ, pyramid.overlayTiles);
    }
    ctx.restore();
  }

  drawMapAttribution(ctx, vp.width, vp.height, isDarkTile, attributionText);
}

function drawArrivalCardOnCanvas(
  ctx: CanvasRenderingContext2D,
  opts: {
    stop: TrajectoryStop;
    point: Point2D;
    width: number;
    height: number;
    scale: number;
    arrivalElapsedMs: number;
    thumb: HTMLImageElement | null;
    incomingDistKm: number | null;
    incomingPassIndex: number | null;
    baseRgb: Rgb;
    isDarkTile: boolean;
    lang: BaseLang;
    unknownPlaceLabel: string;
    visitLabel: (n: number) => string;
  },
): void {
  const {
    stop,
    point,
    width,
    height,
    scale: s,
    arrivalElapsedMs,
    thumb,
    incomingDistKm,
    incomingPassIndex,
    baseRgb,
    isDarkTile: dark,
    lang,
    unknownPlaceLabel,
    visitLabel,
  } = opts;

  // Smooth spring ease-out pop-in over the first 280ms of arrival
  const popT = Math.max(0, Math.min(1, arrivalElapsedMs / 280));
  const c1 = 1.65;
  const c3 = c1 + 1;
  const spring = popT >= 1 ? 1 : 1 + c3 * (popT - 1) ** 3 + c1 * (popT - 1) ** 2;
  const cardScale = 0.84 + 0.16 * spring;
  const alpha = Math.min(1, popT * 2.2);

  const cardW = 248 * s;
  const cardH = 68 * s;
  const pad = 9 * s;
  const thumbSize = cardH - pad * 2;
  const placeBelow = point.y < 145 * s;

  const anchorX = Math.max(cardW * 0.5 + 18 * s, Math.min(width - cardW * 0.5 - 18 * s, point.x));
  const anchorY = placeBelow ? point.y + 18 * s : point.y - 16 * s;
  const liftY = (1 - Math.min(1, popT)) * (placeBelow ? -8 * s : 8 * s);

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(anchorX, anchorY + liftY);
  ctx.scale(cardScale, cardScale);

  const rx = -cardW * 0.5;
  const ry = placeBelow ? 0 : -cardH;

  // Card drop shadow + surface
  ctx.save();
  ctx.shadowColor = dark ? "rgba(0, 0, 0, 0.55)" : "rgba(0, 0, 0, 0.18)";
  ctx.shadowBlur = 22 * s;
  ctx.shadowOffsetY = 6 * s;
  roundRectPath(ctx, rx, ry, cardW, cardH, 13 * s);
  ctx.fillStyle = dark ? "rgba(23, 24, 27, 0.94)" : "rgba(255, 255, 255, 0.95)";
  ctx.fill();
  ctx.restore();

  roundRectPath(ctx, rx, ry, cardW, cardH, 13 * s);
  ctx.strokeStyle = dark ? "rgba(255, 255, 255, 0.12)" : "rgba(0, 0, 0, 0.09)";
  ctx.lineWidth = Math.max(1, 1.1 * s);
  ctx.stroke();

  // Thumbnail (aspect-fill cover crop)
  const tx = rx + pad;
  const ty = ry + pad;
  ctx.save();
  roundRectPath(ctx, tx, ty, thumbSize, thumbSize, 8 * s);
  ctx.clip();
  ctx.fillStyle = dark ? "#22242a" : "#e8e9ed";
  ctx.fillRect(tx, ty, thumbSize, thumbSize);
  if (thumb && thumb.naturalWidth > 0 && thumb.naturalHeight > 0) {
    const aspect = thumb.naturalWidth / thumb.naturalHeight;
    let sw = thumb.naturalWidth;
    let sh = thumb.naturalHeight;
    let sx = 0;
    let sy = 0;
    if (aspect > 1) {
      sw = sh;
      sx = (thumb.naturalWidth - sw) * 0.5;
    } else if (aspect < 1) {
      sh = sw;
      sy = (thumb.naturalHeight - sh) * 0.5;
    }
    ctx.drawImage(thumb, sx, sy, sw, sh, tx, ty, thumbSize, thumbSize);
  } else {
    ctx.fillStyle = rgbaStr(baseRgb, 0.2);
    ctx.fillRect(tx, ty, thumbSize, thumbSize);
  }
  if (stop.items.length > 1) {
    const cnt = String(stop.items.length);
    ctx.font = `600 ${Math.round(9.5 * s)}px "Inter", sans-serif`;
    const cw = ctx.measureText(cnt).width + 7 * s;
    const ch = 14 * s;
    roundRectPath(ctx, tx + thumbSize - cw - 3 * s, ty + thumbSize - ch - 3 * s, cw, ch, 4 * s);
    ctx.fillStyle = "rgba(0, 0, 0, 0.72)";
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.fillText(cnt, tx + thumbSize - cw + 0.5 * s, ty + thumbSize - ch * 0.5 - 2.5 * s);
  }
  ctx.restore();

  // Text details
  const textX = tx + thumbSize + 10 * s;
  const maxTextW = rx + cardW - pad - textX;
  const fontFamily = `"Inter", "PingFang SC", "Microsoft YaHei", sans-serif`;

  const placeRaw =
    shortCityName(stop.locationName, lang) ??
    formatLocation(stop.locationName, lang) ??
    unknownPlaceLabel;

  let badgeW = 0;
  const visitText = stop.visitNumber > 1 ? visitLabel(stop.visitNumber) : "";
  if (visitText) {
    ctx.font = `600 ${Math.round(9.5 * s)}px ${fontFamily}`;
    badgeW = ctx.measureText(visitText).width + 10 * s;
  }

  ctx.font = `600 ${Math.round(12.5 * s)}px ${fontFamily}`;
  ctx.fillStyle = dark ? "#ededef" : "#1b1c1f";
  ctx.textBaseline = "top";
  const placeTitle = truncateCanvasText(ctx, placeRaw, Math.max(40 * s, maxTextW - (badgeW ? badgeW + 6 * s : 0)));
  const titleY = ty + 2 * s;
  ctx.fillText(placeTitle, textX, titleY);

  if (visitText) {
    const titleW = ctx.measureText(placeTitle).width;
    const bx = textX + titleW + 6 * s;
    const bh = 15 * s;
    roundRectPath(ctx, bx, titleY - 0.5 * s, badgeW, bh, 999);
    ctx.fillStyle = rgbaStr(baseRgb, dark ? 0.22 : 0.13);
    ctx.fill();
    ctx.font = `600 ${Math.round(9.5 * s)}px ${fontFamily}`;
    ctx.fillStyle = rgbaStr(baseRgb, 1);
    ctx.textBaseline = "middle";
    ctx.fillText(visitText, bx + 5 * s, titleY + bh * 0.5 - 0.5 * s);
  }

  ctx.font = `400 ${Math.round(10.5 * s)}px ${fontFamily}`;
  ctx.fillStyle = dark ? "#a3a6ad" : "#5d6068";
  ctx.textBaseline = "top";
  ctx.fillText(
    truncateCanvasText(ctx, formatDateTime(stop.firstTakenAt, lang), maxTextW),
    textX,
    ty + 21 * s,
  );

  if (incomingDistKm !== null) {
    const distStr = `+${formatDistanceKm(incomingDistKm)}`;
    ctx.font = `500 ${Math.round(10 * s)}px ${fontFamily}`;
    ctx.fillStyle = dark ? "#7c808a" : "#8b8e96";
    ctx.fillText(distStr, textX, ty + 37 * s);
    if (incomingPassIndex && incomingPassIndex > 1) {
      const dw = ctx.measureText(distStr).width;
      ctx.font = `600 ${Math.round(10 * s)}px ${fontFamily}`;
      ctx.fillStyle = rgbaStr(baseRgb, 1);
      ctx.fillText(`×${incomingPassIndex}`, textX + dw + 7 * s, ty + 37 * s);
    }
  }

  ctx.restore();
}

/**
 * Draw a single clipped vertical odometer digit slot (`0–9`) gliding from `fromDigit` to `toDigit`.
 */
function drawRollingDigitSlot(
  ctx: CanvasRenderingContext2D,
  reel: RollingDigitReel,
  x: number,
  y: number,
  slotW: number,
  slotH: number,
  fillStyle: string,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - 1, y, slotW + 2, slotH);
  ctx.clip();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const cx = x + slotW * 0.5;
  const cy = y + slotH * 0.54;

  if (reel.progress >= 1 || reel.fromDigit === reel.toDigit) {
    ctx.fillStyle = fillStyle;
    ctx.fillText(String(reel.toDigit), cx, cy);
  } else {
    const p = easeOutCubic(reel.progress);
    const travel = slotH * 1.05;
    const baseAlpha = ctx.globalAlpha;

    // Outgoing digit rolls out smoothly
    ctx.globalAlpha = baseAlpha * Math.max(0, 1 - p * 1.15);
    ctx.fillStyle = fillStyle;
    ctx.fillText(String(reel.fromDigit), cx, cy - reel.direction * p * travel);

    // Incoming digit rolls into center
    ctx.globalAlpha = baseAlpha * Math.min(1, p * 1.35);
    ctx.fillText(String(reel.toDigit), cx, cy + reel.direction * (1 - p) * travel);
  }

  ctx.restore();
}

/**
 * Fixed-position top-left Rolling Year + Date Clock for exported videos.
 * Large bold rolling Year on top, smaller rolling Date below, with optional compact live telemetry.
 */
function drawRollingDateClockOnCanvas(
  ctx: CanvasRenderingContext2D,
  opts: {
    clock: RollingClockState;
    trajectory: GeoTrajectory;
    snap: TrajectoryPlaybackSnapshot;
    width: number;
    height: number;
    scale: number;
    baseRgb: Rgb;
    isDarkTile: boolean;
    lang: BaseLang;
    showTelemetry: boolean;
    stopLabel: string;
    unknownPlaceLabel: string;
    maxOverlapLabel: string | null;
    fadeAlpha?: number;
  },
): void {
  const {
    clock,
    trajectory: traj,
    snap,
    width,
    height,
    scale: s,
    baseRgb,
    isDarkTile: dark,
    lang,
    showTelemetry,
    stopLabel,
    unknownPlaceLabel,
    maxOverlapLabel,
    fadeAlpha = 1,
  } = opts;
  if (fadeAlpha <= 0.01) return;

  const stop = traj.stops[Math.min(snap.currentStopIndex, traj.stops.length - 1)];
  if (!stop) return;

  const isPortrait = height > width * 1.05;
  const marginX = (isPortrait ? 24 : 26) * s;
  const marginY = isPortrait ? Math.max(40 * s, height * 0.048) : 24 * s;
  const fontFamily = `"Inter", "PingFang SC", "Microsoft YaHei", sans-serif`;

  const yearFontSize = Math.round(44 * s);
  const dateFontSize = Math.round(17 * s);
  const subFontSize = Math.round(12 * s);

  ctx.save();
  ctx.globalAlpha = fadeAlpha;

  ctx.font = `700 ${yearFontSize}px ${fontFamily}`;
  const yearDigitW = Math.ceil(ctx.measureText("0").width * 1.02);
  const yearSlotH = Math.round(yearFontSize * 1.12);
  const yearTotalW = yearDigitW * 4;

  ctx.font = `600 ${dateFontSize}px ${fontFamily}`;
  const dateDigitW = Math.ceil(ctx.measureText("0").width * 1.02);
  const dateSlotH = Math.round(dateFontSize * 1.24);
  const sep1 = lang === "zh" ? "月" : " · ";
  const sep2 = lang === "zh" ? "日" : "";
  const sep1W = ctx.measureText(sep1).width;
  const sep2W = sep2 ? ctx.measureText(sep2).width : 0;
  const dateTotalW = dateDigitW * 4 + sep1W + sep2W + 4 * s;

  // Live telemetry text beneath the date when enabled
  let coveredKm = 0;
  for (let i = 0; i < snap.completedLegs; i++) {
    coveredKm += traj.legs[i]!.distanceKm;
  }
  if (snap.activeLegIndex !== null) {
    coveredKm += traj.legs[snap.activeLegIndex]!.distanceKm * snap.activeLegProgress;
  }
  const placeText =
    shortCityName(stop.locationName, lang) ??
    formatLocation(stop.locationName, lang) ??
    unknownPlaceLabel;
  const distText = formatDistanceKm(coveredKm);

  ctx.font = `500 ${subFontSize}px ${fontFamily}`;
  const placeW = Math.min(130 * s, ctx.measureText(placeText).width);
  const stopW = ctx.measureText(stopLabel).width;
  const distW = ctx.measureText(distText).width;
  const overlapW = maxOverlapLabel ? ctx.measureText(maxOverlapLabel).width + 12 * s : 0;
  const telemetryLineW = showTelemetry
    ? Math.min(width - marginX * 2 - 36 * s, 10 * s + placeW + 14 * s + stopW + 14 * s + distW + (overlapW ? 10 * s + overlapW : 0))
    : 0;

  const padX = 18 * s;
  const padY = 14 * s;
  const barW = 4 * s;
  const barGap = 12 * s;
  const contentW = Math.max(yearTotalW, dateTotalW, telemetryLineW - barW - barGap);
  const cardW = Math.min(width - marginX * 2, padX * 2 + barW + barGap + contentW);
  const cardH =
    padY * 2 +
    yearSlotH +
    4 * s +
    dateSlotH +
    (showTelemetry ? 12 * s + 1 + 10 * s + Math.round(subFontSize * 1.4) : 0);

  // Frosted editorial container
  ctx.save();
  ctx.shadowColor = dark ? "rgba(0, 0, 0, 0.52)" : "rgba(0, 0, 0, 0.16)";
  ctx.shadowBlur = 24 * s;
  ctx.shadowOffsetY = 6 * s;
  roundRectPath(ctx, marginX, marginY, cardW, cardH, 16 * s);
  ctx.fillStyle = dark ? "rgba(18, 20, 25, 0.86)" : "rgba(255, 255, 255, 0.90)";
  ctx.fill();
  ctx.restore();

  roundRectPath(ctx, marginX, marginY, cardW, cardH, 16 * s);
  ctx.strokeStyle = dark ? "rgba(255, 255, 255, 0.12)" : "rgba(0, 0, 0, 0.08)";
  ctx.lineWidth = Math.max(1, 1.1 * s);
  ctx.stroke();

  // Accent vertical indicator alongside Year + Date
  const accentX = marginX + padX;
  const accentY = marginY + padY + 4 * s;
  const accentH = yearSlotH + 4 * s + dateSlotH - 8 * s;
  roundRectPath(ctx, accentX, accentY, barW, accentH, 999);
  ctx.fillStyle = rgbaStr(baseRgb, 0.95);
  ctx.fill();

  const textStartX = accentX + barW + barGap;
  const yearY = marginY + padY;
  const primaryColor = dark ? "#f5f6f8" : "#16171a";
  const secondaryColor = dark ? "#c4c8d0" : "#4b4f58";
  const mutedColor = dark ? "#8c919c" : "#767b85";

  // Row 1: Large bold rolling Year (4 digit reels)
  ctx.font = `700 ${yearFontSize}px ${fontFamily}`;
  for (let i = 0; i < 4; i++) {
    drawRollingDigitSlot(
      ctx,
      clock.reels[i]!,
      textStartX + i * yearDigitW,
      yearY,
      yearDigitW,
      yearSlotH,
      primaryColor,
    );
  }

  // Row 2: Smaller rolling Month & Day right beneath the Year
  const dateY = yearY + yearSlotH + 4 * s;
  ctx.font = `600 ${dateFontSize}px ${fontFamily}`;
  let dx = textStartX;
  drawRollingDigitSlot(ctx, clock.reels[4]!, dx, dateY, dateDigitW, dateSlotH, secondaryColor);
  dx += dateDigitW;
  drawRollingDigitSlot(ctx, clock.reels[5]!, dx, dateY, dateDigitW, dateSlotH, secondaryColor);
  dx += dateDigitW + 2 * s;

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = mutedColor;
  ctx.fillText(sep1, dx, dateY + dateSlotH * 0.54);
  dx += sep1W + 2 * s;

  drawRollingDigitSlot(ctx, clock.reels[6]!, dx, dateY, dateDigitW, dateSlotH, secondaryColor);
  dx += dateDigitW;
  drawRollingDigitSlot(ctx, clock.reels[7]!, dx, dateY, dateDigitW, dateSlotH, secondaryColor);
  dx += dateDigitW;

  if (sep2) {
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = mutedColor;
    ctx.fillText(sep2, dx + 1 * s, dateY + dateSlotH * 0.54);
  }

  // Row 3: Compact live location, stop count & distance telemetry
  if (showTelemetry) {
    const divY = dateY + dateSlotH + 10 * s;
    ctx.fillStyle = dark ? "rgba(255, 255, 255, 0.10)" : "rgba(0, 0, 0, 0.08)";
    ctx.fillRect(marginX + padX, divY, cardW - padX * 2, Math.max(1, s));

    const rowY = divY + 11 * s + subFontSize * 0.55;
    let tx = marginX + padX;
    const maxRight = marginX + cardW - padX;

    ctx.beginPath();
    ctx.arc(tx + 3.5 * s, rowY, 3.5 * s, 0, Math.PI * 2);
    ctx.fillStyle = rgbaStr(baseRgb, 1);
    ctx.fill();
    tx += 11 * s;

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `600 ${subFontSize}px ${fontFamily}`;
    ctx.fillStyle = primaryColor;
    const fittedPlace = truncateCanvasText(ctx, placeText, Math.min(placeW, Math.max(40 * s, maxRight - tx - 90 * s)));
    ctx.fillText(fittedPlace, tx, rowY);
    tx += ctx.measureText(fittedPlace).width + 10 * s;

    ctx.font = `500 ${subFontSize}px ${fontFamily}`;
    ctx.fillStyle = secondaryColor;
    if (tx + stopW <= maxRight) {
      ctx.fillText(stopLabel, tx, rowY);
      tx += stopW + 10 * s;
    }
    ctx.fillStyle = mutedColor;
    if (tx + distW <= maxRight) {
      ctx.fillText(distText, tx, rowY);
      tx += distW + 8 * s;
    }

    if (maxOverlapLabel && tx + overlapW <= maxRight + 2 * s) {
      const bh = Math.round(18 * s);
      roundRectPath(ctx, tx, rowY - bh * 0.5, overlapW, bh, 999);
      ctx.fillStyle = rgbaStr(baseRgb, dark ? 0.22 : 0.13);
      ctx.fill();
      ctx.font = `600 ${Math.round(10.5 * s)}px ${fontFamily}`;
      ctx.fillStyle = rgbaStr(baseRgb, 1);
      ctx.fillText(maxOverlapLabel, tx + 6 * s, rowY);
    }
  }

  // Bottom progress rail
  if (showTelemetry) {
    const barH = Math.max(3, Math.round(4 * s));
    ctx.fillStyle = dark ? "rgba(255, 255, 255, 0.12)" : "rgba(0, 0, 0, 0.10)";
    ctx.fillRect(0, height - barH, width, barH);
    ctx.fillStyle = rgbaStr(baseRgb, 0.95);
    ctx.fillRect(0, height - barH, Math.round(width * snap.normalizedProgress), barH);
  }

  ctx.restore();
}

export interface OutroCanvasLabels {
  eyebrow: string;
  title: string;
  dateSpan: string;
  statPhotos: string;
  statPhotosSub?: string;
  statCities: string;
  statCitiesSub: string;
  statDistance: string;
  statDistanceSub: string;
  statFourthLabel: string;
  statFourthValue: string;
  statFourthSub: string;
  topCitiesLabel: string;
  topRouteLabel: string | null;
  topRouteValue: string | null;
  brandFooter: string;
}

/**
 * Build localized copy for the ending summary page so Canvas outro and live React UI stay aligned.
 */
export function buildOutroLabels(
  summary: TrajectorySummary,
  lang: BaseLang,
  t: {
    eyebrow: string;
    title: string;
    spanDays: (days: number) => string;
    photos: string;
    includingVideos: (n: number) => string;
    cities: string;
    places: string;
    countriesSub: (n: number) => string;
    stopsSub: (n: number) => string;
    distance: string;
    legsSub: (n: number) => string;
    peakRoute: string;
    stopsLabel: string;
    yearsSub: (n: number) => string;
    topCities: string;
    mostRepeated: string;
    passes: (n: number) => string;
    unknownPlace: string;
  },
): OutroCanvasLabels {
  const startStr = formatShortDate(summary.startTime, lang);
  const endStr = formatShortDate(summary.endTime, lang);
  const startY = new Date(summary.startTime * 1000).getFullYear();
  const endY = new Date(summary.endTime * 1000).getFullYear();
  const yearRange = startY === endY ? String(startY) : `${startY} — ${endY}`;

  const topRouteText = summary.topCorridor
    ? (() => {
        const a = shortCityName(summary.topCorridor.labelA, lang) ?? t.unknownPlace;
        const b = shortCityName(summary.topCorridor.labelB, lang) ?? t.unknownPlace;
        return a === b ? a : `${a} ↔ ${b}`;
      })()
    : null;

  return {
    eyebrow: t.eyebrow,
    title: `${yearRange} · ${t.title}`,
    dateSpan: `${startStr} — ${endStr} · ${t.spanDays(summary.spanDays)}`,
    statPhotos: t.photos,
    statPhotosSub: summary.videoCount > 0 ? t.includingVideos(summary.videoCount) : undefined,
    statCities: summary.hasNamedCities ? t.cities : t.places,
    statCitiesSub:
      summary.countryCount >= 2 ? t.countriesSub(summary.countryCount) : t.stopsSub(summary.stopCount),
    statDistance: t.distance,
    statDistanceSub: t.legsSub(Math.max(0, summary.stopCount - 1)),
    statFourthLabel: summary.topCorridor ? t.peakRoute : t.stopsLabel,
    statFourthValue: summary.topCorridor
      ? `×${summary.topCorridor.passes}`
      : String(summary.stopCount),
    statFourthSub: summary.topCorridor && topRouteText
      ? topRouteText
      : t.yearsSub(Math.max(1, summary.yearCount)),
    topCitiesLabel: t.topCities,
    topRouteLabel: summary.topCorridor ? t.mostRepeated : null,
    topRouteValue:
      summary.topCorridor && topRouteText
        ? `${topRouteText} · ${t.passes(summary.topCorridor.passes)}`
        : null,
    brandFooter: lang === "zh" ? "小柴相册 ShibaPix · 让每一份回忆井井有条" : "ShibaPix · Your Photos, Your Memories",
  };
}

/**
 * Render the full-frame data-focused Ending Summary Page (片尾汇总页) onto the export Canvas,
 * filling portrait (9:16, 3:4), square (1:1), landscape (16:9, 4:3), and ultrawide (21:9) frames
 * with bold KPI cards and a ranked top-cities bar chart (no bottom photo strip).
 */
function drawEndingSummaryOnCanvas(
  ctx: CanvasRenderingContext2D,
  opts: {
    summary: TrajectorySummary;
    labels: OutroCanvasLabels;
    outroProgress: number;
    width: number;
    height: number;
    scale: number;
    baseRgb: Rgb;
    isDarkTile: boolean;
    lang: BaseLang;
  },
): void {
  const {
    summary,
    labels,
    outroProgress,
    width,
    height,
    scale: s,
    baseRgb,
    isDarkTile: dark,
    lang,
  } = opts;

  const p = Math.max(0, Math.min(1, outroProgress));
  if (p <= 0) return;

  const bgAlpha = easeOutCubic(Math.min(1, p / 0.22));
  const cardIn = easeOutCubic(Math.min(1, Math.max(0, (p - 0.04) / 0.24)));
  const countT = easeOutCubic(Math.min(1, Math.max(0, (p - 0.08) / 0.38)));
  const fontFamily = `"Inter", "PingFang SC", "Microsoft YaHei", sans-serif`;
  const isPortrait = height > width * 1.05;
  const isSquare = !isPortrait && width < height * 1.18;
  const isUltraWide = width > height * 2.0;

  ctx.save();

  // 1. Soft cinematic veil keeping the completed trajectory faintly visible at frame edges
  const grad = ctx.createRadialGradient(
    width * 0.5,
    height * 0.5,
    Math.min(width, height) * 0.06,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.72,
  );
  if (dark) {
    grad.addColorStop(0, `rgba(11, 13, 18, ${(0.84 * bgAlpha).toFixed(3)})`);
    grad.addColorStop(1, `rgba(8, 10, 14, ${(0.68 * bgAlpha).toFixed(3)})`);
  } else {
    grad.addColorStop(0, `rgba(248, 245, 239, ${(0.88 * bgAlpha).toFixed(3)})`);
    grad.addColorStop(1, `rgba(235, 231, 222, ${(0.72 * bgAlpha).toFixed(3)})`);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // 2. Full-frame editorial poster card filling ~90% x ~88% of the canvas
  const cardW = Math.round(width * (isUltraWide ? 0.88 : 0.90));
  const cardH = Math.round(height * 0.88);
  const cardX = (width - cardW) * 0.5;
  const liftY = (1 - cardIn) * 24 * s;
  const cardY = (height - cardH) * 0.5 + liftY;

  const padX = Math.round(cardW * (isPortrait ? 0.062 : 0.045));
  const padY = Math.round(cardH * (isPortrait ? 0.042 : 0.052));
  const innerW = cardW - padX * 2;
  const innerH = cardH - padY * 2;
  const secGap = Math.round(Math.max(14 * s, innerH * (isPortrait ? 0.026 : 0.034)));

  ctx.globalAlpha = cardIn;

  // Card surface + shadow + top accent shimmer bar
  ctx.save();
  ctx.shadowColor = dark ? "rgba(0, 0, 0, 0.64)" : "rgba(0, 0, 0, 0.16)";
  ctx.shadowBlur = 42 * s;
  ctx.shadowOffsetY = 14 * s;
  roundRectPath(ctx, cardX, cardY, cardW, cardH, 24 * s);
  ctx.fillStyle = dark ? "rgba(19, 21, 27, 0.92)" : "rgba(255, 255, 255, 0.95)";
  ctx.fill();
  ctx.restore();

  roundRectPath(ctx, cardX, cardY, cardW, cardH, 24 * s);
  ctx.strokeStyle = dark ? "rgba(255, 255, 255, 0.13)" : "rgba(0, 0, 0, 0.08)";
  ctx.lineWidth = Math.max(1, 1.3 * s);
  ctx.stroke();

  ctx.save();
  roundRectPath(ctx, cardX, cardY, cardW, cardH, 24 * s);
  ctx.clip();
  const topBarGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY);
  topBarGrad.addColorStop(0, rgbaStr(baseRgb, 0.08));
  topBarGrad.addColorStop(0.5, rgbaStr(baseRgb, 0.96));
  topBarGrad.addColorStop(1, rgbaStr(baseRgb, 0.08));
  ctx.fillStyle = topBarGrad;
  ctx.fillRect(cardX, cardY, cardW, Math.max(3, 4 * s));
  ctx.restore();

  const fgPrimary = dark ? "#f5f6f8" : "#15161a";
  const fgSecondary = dark ? "#a8aeb9" : "#555964";
  const fgMuted = dark ? "#7c8290" : "#7e8490";
  const tileBg = dark ? "rgba(255, 255, 255, 0.055)" : "rgba(20, 22, 28, 0.042)";
  const tileBorder = dark ? "rgba(255, 255, 255, 0.09)" : "rgba(0, 0, 0, 0.065)";
  const accentTileBg = rgbaStr(baseRgb, dark ? 0.11 : 0.075);
  const accentTileBorder = rgbaStr(baseRgb, dark ? 0.34 : 0.24);
  const centerX = cardX + cardW * 0.5;

  // 3. Header Band
  const eyebrowH = Math.round(Math.max(24 * s, Math.min(34 * s, innerH * 0.042)));
  const titleFont = Math.round(
    Math.max(22 * s, Math.min(isPortrait ? 46 * s : 44 * s, innerW * (isPortrait ? 0.068 : 0.046), innerH * 0.072)),
  );
  const spanFont = Math.round(Math.max(12 * s, Math.min(20 * s, innerH * 0.028)));
  const hGap1 = Math.round(Math.max(8 * s, innerH * 0.014));
  const hGap2 = Math.round(Math.max(6 * s, innerH * 0.010));

  let curY = cardY + padY;

  ctx.font = `600 ${Math.round(eyebrowH * 0.45)}px ${fontFamily}`;
  const eyeW = ctx.measureText(labels.eyebrow).width + Math.round(eyebrowH * 1.15);
  roundRectPath(ctx, centerX - eyeW * 0.5, curY, eyeW, eyebrowH, 999);
  ctx.fillStyle = rgbaStr(baseRgb, dark ? 0.22 : 0.13);
  ctx.fill();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = rgbaStr(baseRgb, 1);
  ctx.fillText(labels.eyebrow, centerX, curY + eyebrowH * 0.52);
  curY += eyebrowH + hGap1;

  ctx.font = `800 ${titleFont}px ${fontFamily}`;
  ctx.fillStyle = fgPrimary;
  ctx.textBaseline = "top";
  ctx.fillText(truncateCanvasText(ctx, labels.title, innerW), centerX, curY);
  curY += Math.round(titleFont * 1.18) + hGap2;

  ctx.font = `500 ${spanFont}px ${fontFamily}`;
  ctx.fillStyle = fgSecondary;
  ctx.fillText(truncateCanvasText(ctx, labels.dateSpan, innerW), centerX, curY);
  curY += Math.round(spanFont * 1.32);

  // 4. Footer Band reservation
  const footerH = Math.round(Math.max(24 * s, Math.min(44 * s, innerH * 0.052)));
  const footerY = cardY + cardH - padY - footerH;

  // 5. Main Data Body spanning cleanly from header to footer
  const bodyY = curY + secGap;
  const bodyH = Math.max(120, footerY - secGap - bodyY);
  const topCities = summary.topCities.slice(0, 5);
  const hasTopCities = topCities.length > 0;

  const animPhotos = Math.max(1, Math.round(summary.totalItems * countT));
  const targetCities = summary.hasNamedCities ? summary.cityCount : summary.placeCount;
  const animCities = Math.max(1, Math.round(targetCities * countT));
  const animDist = formatDistanceKm(summary.totalDistanceKm * countT);
  const animFourth = summary.topCorridor
    ? `×${Math.max(1, Math.round(summary.topCorridor.passes * countT))}`
    : String(Math.max(1, Math.round(summary.stopCount * countT)));

  const stats = [
    {
      label: labels.statPhotos,
      value: animPhotos.toLocaleString(),
      sub:
        labels.statPhotosSub ??
        (lang === "zh"
          ? `跨越 ${Math.max(1, summary.yearCount)} 个年份`
          : `${Math.max(1, summary.yearCount)} ${summary.yearCount === 1 ? "year" : "years"}`),
      accent: false,
    },
    {
      label: labels.statCities,
      value: animCities.toLocaleString(),
      sub: labels.statCitiesSub,
      accent: false,
    },
    {
      label: labels.statDistance,
      value: animDist,
      sub: labels.statDistanceSub,
      accent: false,
    },
    {
      label: labels.statFourthLabel,
      value: animFourth,
      sub: labels.statFourthSub,
      accent: Boolean(summary.topCorridor),
    },
  ];

  // Helper: draw 4 KPI tiles filling an arbitrary bounding box (gx, gy, gw, gh)
  const drawStatsGrid = (
    gx: number,
    gy: number,
    gw: number,
    gh: number,
    cols: number,
    rows: number,
  ) => {
    const gap = Math.round(Math.max(10 * s, Math.min(gw, gh) * 0.032));
    const tileW = (gw - gap * (cols - 1)) / cols;
    const tileH = (gh - gap * (rows - 1)) / rows;
    const labelFont = Math.round(Math.max(11 * s, Math.min(20 * s, tileH * 0.125, tileW * 0.078)));
    const subFont = Math.round(Math.max(10.5 * s, Math.min(18 * s, tileH * 0.115, tileW * 0.072)));

    for (let i = 0; i < stats.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const tx = gx + col * (tileW + gap);
      const ty = gy + row * (tileH + gap);
      const st = stats[i]!;

      roundRectPath(ctx, tx, ty, tileW, tileH, 16 * s);
      ctx.fillStyle = st.accent ? accentTileBg : tileBg;
      ctx.fill();
      ctx.strokeStyle = st.accent ? accentTileBorder : tileBorder;
      ctx.lineWidth = Math.max(1, 1.15 * s);
      ctx.stroke();

      const tileCx = tx + tileW * 0.5;
      const tileCy = ty + tileH * 0.5;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      // Auto-scale hero numeral cleanly to fill tile width & height without truncation
      const rawValFont = Math.round(
        Math.max(22 * s, Math.min(58 * s, tileH * 0.34, tileW * (st.value.length > 8 ? 0.155 : 0.22))),
      );
      let valFont = rawValFont;
      ctx.font = `800 ${valFont}px ${fontFamily}`;
      const maxValW = tileW - 24 * s;
      const measuredW = ctx.measureText(st.value).width;
      if (measuredW > maxValW && measuredW > 0) {
        valFont = Math.max(Math.round(16 * s), Math.floor((valFont * maxValW) / measuredW));
      }

      const labelY = tileCy - valFont * 0.62 - labelFont * 0.65;
      const subY = tileCy + valFont * 0.62 + subFont * 0.68;

      ctx.font = `500 ${labelFont}px ${fontFamily}`;
      ctx.fillStyle = fgSecondary;
      ctx.fillText(truncateCanvasText(ctx, st.label, tileW - 20 * s), tileCx, Math.max(ty + labelFont * 1.1, labelY));

      ctx.font = `800 ${valFont}px ${fontFamily}`;
      ctx.fillStyle = st.accent ? rgbaStr(baseRgb, 1) : fgPrimary;
      ctx.fillText(st.value, tileCx, tileCy);

      ctx.font = `500 ${subFont}px ${fontFamily}`;
      ctx.fillStyle = st.accent ? fgSecondary : fgMuted;
      ctx.fillText(truncateCanvasText(ctx, st.sub, tileW - 20 * s), tileCx, Math.min(ty + tileH - subFont * 1.1, subY));
    }
  };

  // Helper: draw full-bleed Ranked Top Cities bar chart filling (cx, cy, cw, ch)
  const drawCitiesLeaderboard = (cx: number, cy: number, cw: number, ch: number) => {
    roundRectPath(ctx, cx, cy, cw, ch, 18 * s);
    ctx.fillStyle = tileBg;
    ctx.fill();
    ctx.strokeStyle = tileBorder;
    ctx.lineWidth = Math.max(1, 1.15 * s);
    ctx.stroke();

    const innerPadX = Math.round(Math.max(18 * s, cw * 0.045));
    const innerPadY = Math.round(Math.max(14 * s, ch * 0.055));
    const contentW = cw - innerPadX * 2;
    const headFont = Math.round(Math.max(12 * s, Math.min(20 * s, ch * 0.055)));

    // Section Header
    const headY = cy + innerPadY + headFont * 0.5;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.font = `600 ${headFont}px ${fontFamily}`;
    ctx.fillStyle = fgPrimary;
    ctx.fillText(labels.topCitiesLabel, cx + innerPadX, headY);

    ctx.textAlign = "right";
    ctx.font = `500 ${Math.round(headFont * 0.85)}px ${fontFamily}`;
    ctx.fillStyle = fgMuted;
    const totalLabel =
      lang === "zh"
        ? `共 ${targetCities.toLocaleString()} 个地点 · 占比`
        : `${targetCities.toLocaleString()} places · share`;
    ctx.fillText(totalLabel, cx + cw - innerPadX, headY);

    const listTop = cy + innerPadY + headFont + Math.round(Math.max(12 * s, ch * 0.04));
    const listBottom = cy + ch - innerPadY;
    const listH = Math.max(40, listBottom - listTop);
    const n = topCities.length;
    const rowH = listH / Math.max(1, n);
    const maxCityCount = Math.max(1, topCities[0]!.count);
    const totalItemsSafe = Math.max(1, summary.totalItems);

    const nameFont = Math.round(Math.max(12 * s, Math.min(22 * s, rowH * 0.31)));
    const countFont = Math.round(Math.max(11 * s, Math.min(19 * s, rowH * 0.27)));
    const barH = Math.round(Math.max(6 * s, Math.min(13 * s, rowH * 0.16)));

    for (let i = 0; i < n; i++) {
      const c = topCities[i]!;
      const ry = listTop + i * rowH;
      const rowMidY = ry + rowH * 0.5;
      const textY = rowMidY - barH * 0.85;
      const barY = rowMidY + barH * 0.35;

      // Rank badge (01..05)
      const rankStr = String(i + 1).padStart(2, "0");
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = `700 ${Math.round(nameFont * 0.88)}px ${fontFamily}`;
      ctx.fillStyle = i === 0 ? rgbaStr(baseRgb, 1) : fgMuted;
      ctx.fillText(rankStr, cx + innerPadX, textY);

      const rankW = Math.round(nameFont * 1.9);
      const countAnimated = Math.max(1, Math.round(c.count * countT));
      const pct = Math.max(1, Math.round((c.count / totalItemsSafe) * 100));
      const countStr = `${countAnimated.toLocaleString()}  ·  ${pct}%`;

      ctx.font = `600 ${countFont}px ${fontFamily}`;
      const countW = ctx.measureText(countStr).width;
      ctx.textAlign = "right";
      ctx.fillStyle = i === 0 ? fgPrimary : fgSecondary;
      ctx.fillText(countStr, cx + cw - innerPadX, textY);

      // City Name
      ctx.textAlign = "left";
      ctx.font = `600 ${nameFont}px ${fontFamily}`;
      ctx.fillStyle = fgPrimary;
      const maxNameW = Math.max(40, contentW - rankW - countW - 14 * s);
      ctx.fillText(truncateCanvasText(ctx, c.label, maxNameW), cx + innerPadX + rankW, textY);

      // Bar track + animated gradient fill
      const barX = cx + innerPadX;
      roundRectPath(ctx, barX, barY, contentW, barH, 999);
      ctx.fillStyle = dark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.07)";
      ctx.fill();

      const fillRatio = Math.max(0.04, (c.count / maxCityCount) * countT);
      const fillW = Math.max(barH, contentW * fillRatio);
      roundRectPath(ctx, barX, barY, fillW, barH, 999);
      const barGrad = ctx.createLinearGradient(barX, barY, barX + fillW, barY);
      const alphaEnd = i === 0 ? 1.0 : Math.max(0.45, 0.85 - i * 0.1);
      barGrad.addColorStop(0, rgbaStr(baseRgb, alphaEnd * 0.65));
      barGrad.addColorStop(1, rgbaStr(baseRgb, alphaEnd));
      ctx.fillStyle = barGrad;
      ctx.fill();
    }
  };

  if (isPortrait) {
    if (hasTopCities) {
      const statsH = Math.round((bodyH - secGap) * 0.49);
      const citiesH = bodyH - secGap - statsH;
      drawStatsGrid(cardX + padX, bodyY, innerW, statsH, 2, 2);
      drawCitiesLeaderboard(cardX + padX, bodyY + statsH + secGap, innerW, citiesH);
    } else {
      drawStatsGrid(cardX + padX, bodyY, innerW, bodyH, 2, 2);
    }
  } else if (hasTopCities) {
    const colGap = Math.round(Math.max(14 * s, innerW * 0.025));
    const leftW = Math.round((innerW - colGap) * (isSquare ? 0.52 : 0.55));
    const rightW = innerW - colGap - leftW;
    drawStatsGrid(cardX + padX, bodyY, leftW, bodyH, 2, 2);
    drawCitiesLeaderboard(cardX + padX + leftW + colGap, bodyY, rightW, bodyH);
  } else {
    drawStatsGrid(cardX + padX, bodyY, innerW, bodyH, isSquare ? 2 : 4, isSquare ? 2 : 1);
  }

  // 6. Quiet Brand Footer with top hairline
  ctx.fillStyle = tileBorder;
  ctx.fillRect(cardX + padX, footerY, innerW, Math.max(1, s));

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `500 ${Math.round(Math.max(11 * s, Math.min(16 * s, footerH * 0.42)))}px ${fontFamily}`;
  ctx.fillStyle = fgMuted;
  ctx.fillText(labels.brandFooter, centerX, footerY + footerH * 0.58);

  ctx.restore();
}

function drawExportHudOnCanvas(
  ctx: CanvasRenderingContext2D,
  opts: {
    trajectory: GeoTrajectory;
    snap: TrajectoryPlaybackSnapshot;
    width: number;
    height: number;
    scale: number;
    baseRgb: Rgb;
    isDarkTile: boolean;
    lang: BaseLang;
    stopLabel: string;
    unknownPlaceLabel: string;
    maxOverlapLabel: string | null;
    fadeAlpha?: number;
  },
): void {
  const {
    trajectory: traj,
    snap,
    width,
    height,
    scale: s,
    baseRgb,
    isDarkTile: dark,
    lang,
    stopLabel,
    unknownPlaceLabel,
    maxOverlapLabel,
    fadeAlpha = 1,
  } = opts;
  if (fadeAlpha <= 0.01) return;

  const stop = traj.stops[Math.min(snap.currentStopIndex, traj.stops.length - 1)];
  if (!stop) return;

  let coveredKm = 0;
  for (let i = 0; i < snap.completedLegs; i++) {
    coveredKm += traj.legs[i]!.distanceKm;
  }
  if (snap.activeLegIndex !== null) {
    coveredKm += traj.legs[snap.activeLegIndex]!.distanceKm * snap.activeLegProgress;
  }

  const fontFamily = `"Inter", "PingFang SC", "Microsoft YaHei", sans-serif`;
  const dateText = formatShortDate(stop.firstTakenAt, lang);
  const placeText =
    shortCityName(stop.locationName, lang) ??
    formatLocation(stop.locationName, lang) ??
    unknownPlaceLabel;
  const distText = formatDistanceKm(coveredKm);

  const margin = 20 * s;
  const pillH = 38 * s;
  const padX = 14 * s;
  const gap = 10 * s;

  ctx.save();
  ctx.globalAlpha = fadeAlpha;
  ctx.font = `600 ${Math.round(13 * s)}px ${fontFamily}`;
  const dateW = ctx.measureText(dateText).width;
  const placeW = Math.min(200 * s, ctx.measureText(placeText).width);
  ctx.font = `500 ${Math.round(12 * s)}px ${fontFamily}`;
  const stopW = ctx.measureText(stopLabel).width;
  const distW = ctx.measureText(distText).width;
  const overlapW = maxOverlapLabel ? ctx.measureText(maxOverlapLabel).width + 14 * s : 0;

  const pillW = Math.min(
    width - margin * 2,
    padX * 2 + 8 * s + gap + dateW + gap + placeW + gap + stopW + gap + distW + (overlapW ? gap + overlapW : 0) + 12 * s,
  );

  ctx.save();
  ctx.shadowColor = dark ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.14)";
  ctx.shadowBlur = 18 * s;
  ctx.shadowOffsetY = 4 * s;
  roundRectPath(ctx, margin, margin, pillW, pillH, 11 * s);
  ctx.fillStyle = dark ? "rgba(23, 24, 27, 0.90)" : "rgba(255, 255, 255, 0.92)";
  ctx.fill();
  ctx.restore();

  roundRectPath(ctx, margin, margin, pillW, pillH, 11 * s);
  ctx.strokeStyle = dark ? "rgba(255, 255, 255, 0.11)" : "rgba(0, 0, 0, 0.08)";
  ctx.lineWidth = Math.max(1, s);
  ctx.stroke();

  const cy = margin + pillH * 0.5;
  let cxPos = margin + padX;

  ctx.beginPath();
  ctx.arc(cxPos + 4 * s, cy, 4 * s, 0, Math.PI * 2);
  ctx.fillStyle = rgbaStr(baseRgb, 1);
  ctx.fill();
  cxPos += 8 * s + gap;

  ctx.textBaseline = "middle";
  ctx.font = `600 ${Math.round(13 * s)}px ${fontFamily}`;
  ctx.fillStyle = dark ? "#ededef" : "#1b1c1f";
  ctx.fillText(dateText, cxPos, cy);
  cxPos += dateW + gap;

  ctx.fillStyle = dark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.18)";
  ctx.fillRect(cxPos - gap * 0.5, cy - 6 * s, Math.max(1, s), 12 * s);

  ctx.fillStyle = dark ? "#ededef" : "#1b1c1f";
  const fittedPlace = truncateCanvasText(ctx, placeText, placeW);
  ctx.fillText(fittedPlace, cxPos, cy);
  cxPos += ctx.measureText(fittedPlace).width + gap;

  ctx.font = `500 ${Math.round(12 * s)}px ${fontFamily}`;
  ctx.fillStyle = dark ? "#a3a6ad" : "#5d6068";
  ctx.fillText(stopLabel, cxPos, cy);
  cxPos += stopW + gap;

  ctx.fillStyle = dark ? "#7c808a" : "#787c86";
  ctx.fillText(distText, cxPos, cy);
  cxPos += distW + gap;

  if (maxOverlapLabel && cxPos + overlapW <= margin + pillW - padX * 0.5) {
    const bh = 21 * s;
    roundRectPath(ctx, cxPos, cy - bh * 0.5, overlapW, bh, 999);
    ctx.fillStyle = rgbaStr(baseRgb, dark ? 0.22 : 0.13);
    ctx.fill();
    ctx.font = `600 ${Math.round(11 * s)}px ${fontFamily}`;
    ctx.fillStyle = rgbaStr(baseRgb, 1);
    ctx.fillText(maxOverlapLabel, cxPos + 7 * s, cy);
  }

  const barH = Math.max(3, Math.round(4 * s));
  ctx.fillStyle = dark ? "rgba(255, 255, 255, 0.12)" : "rgba(0, 0, 0, 0.10)";
  ctx.fillRect(0, height - barH, width, barH);
  ctx.fillStyle = rgbaStr(baseRgb, 0.95);
  ctx.fillRect(0, height - barH, Math.round(width * snap.normalizedProgress), barH);

  ctx.restore();
}

export interface ExportTrailVideoOptions {
  trajectory: GeoTrajectory;
  durationSec: number;
  fps: 30 | 60;
  width: number;
  height: number;
  overlapMode: TrajectoryOverlapMode;
  scope: "fit" | "view";
  currentView?: CurrentMapView;
  cinematicCamera: boolean;
  showArrivalCard: boolean;
  showDateClock: boolean;
  showHud: boolean;
  showOutro: boolean;
  provider: MapTileProvider;
  overlayProvider?: MapTileProvider;
  maxZoom: number;
  browserTone?: string;
  attributionText: string;
  isDarkTile: boolean;
  baseRgb: Rgb;
  lang: BaseLang;
  labels: {
    unknownPlace: string;
    stopProgress: (cur: number, total: number) => string;
    visitCount: (n: number) => string;
    maxOverlap: (n: number) => string;
    outro: OutroCanvasLabels;
  };
  onProgress: (p: {
    phase: "tiles" | "thumbs" | "encoding" | "finalizing";
    percent: number;
    frame?: number;
    totalFrames?: number;
  }) => void;
  signal: AbortSignal;
}

export interface ExportTrailVideoResult {
  saved: boolean;
  path?: string;
}

/**
 * Export the animated chronological trajectory as a smooth H.264 MP4 (Tauri native hardware / FFmpeg)
 * or WebM/MP4 download (browser preview) at the exact user-specified video duration.
 */
export async function exportTrajectoryVideo(
  opts: ExportTrailVideoOptions,
): Promise<ExportTrailVideoResult> {
  const {
    trajectory,
    durationSec,
    fps,
    width,
    height,
    overlapMode,
    scope,
    currentView,
    cinematicCamera,
    showArrivalCard,
    showDateClock,
    showHud,
    showOutro,
    provider,
    overlayProvider,
    maxZoom,
    browserTone,
    attributionText,
    isDarkTile,
    baseRgb,
    lang,
    labels,
    onProgress,
    signal,
  } = opts;

  const summary = computeTrajectorySummary(trajectory, lang);
  const outroSec = showOutro ? Math.min(3.4, Math.max(1.8, durationSec * 0.24)) : 0;
  // Give cinematic camera a slightly longer hold tail so the finale pull-back glides smoothly into the full route!
  const holdSec = showOutro
    ? cinematicCamera
      ? Math.min(1.45, Math.max(0.7, durationSec * 0.11))
      : Math.min(0.85, Math.max(0.35, durationSec * 0.06))
    : cinematicCamera
      ? 2.0
      : 1.5;

  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
  const defaultName = `ShibaPix-Trail-${stamp}.mp4`;

  let outPath: string | undefined;
  let sessionId: string | undefined;

  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const picked = await save({
      defaultPath: defaultName,
      filters: [{ name: "MP4 Video", extensions: ["mp4"] }],
    });
    if (!picked) return { saved: false };
    outPath = /\.mp4$/i.test(picked) ? picked : `${picked}.mp4`;
  }

  const staticVp = computeExportViewport(trajectory.stops, width, height, maxZoom, scope, currentView);
  const scale = Math.max(0.78, Math.min(width, height) / 760);
  const totalFrames = Math.max(30, Math.round(durationSec * fps));

  // 1. Preload map tiles: multi-zoom tile pyramid when cinematic camera is on, or single baked canvas when static
  onProgress({ phase: "tiles", percent: 0 });
  const tilePyramid = cinematicCamera
    ? await preloadCinematicTiles(
        trajectory,
        width,
        height,
        provider,
        overlayProvider,
        maxZoom,
        (r) => onProgress({ phase: "tiles", percent: Math.round(r * 14) }),
        signal,
      )
    : null;
  const baseCanvas = !cinematicCamera
    ? await bakeMapBackground(
        staticVp,
        provider,
        overlayProvider,
        maxZoom,
        browserTone,
        isDarkTile,
        attributionText,
        (r) => onProgress({ phase: "tiles", percent: Math.round(r * 12) }),
        signal,
      )
    : null;
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");

  // 2. Preload unique cover thumbnails when arrival cards are enabled
  const thumbsById = new Map<string, HTMLImageElement | null>();
  const neededIds = new Set<string>();
  if (showArrivalCard) {
    for (const s of trajectory.stops) neededIds.add(s.cover.id);
  }
  if (neededIds.size > 0) {
    onProgress({ phase: "thumbs", percent: 14 });
    const uniqueCoverIds = [...neededIds];
    let loaded = 0;
    await runPool(
      uniqueCoverIds,
      12,
      async (id) => {
        thumbsById.set(id, await loadImageCrossOrigin(thumbUrl(id, "sm")));
        loaded += 1;
        onProgress({ phase: "thumbs", percent: 14 + Math.round((loaded / Math.max(1, uniqueCoverIds.length)) * 6) });
      },
      signal,
    );
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  }

  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = width;
  exportCanvas.height = height;
  const ctx = exportCanvas.getContext("2d", { willReadFrequently: isTauri })!;
  const clockState = createRollingClockState(trajectory.startTime);
  const dtSec = 1 / fps;

  const renderFrame = (frameIndex: number) => {
    const state = exportFrameTimeline(trajectory, frameIndex, totalFrames, fps, holdSec, outroSec);
    const { snap, arrivalElapsedMs, currentTimestamp, isOutro, outroProgress, holdProgress } = state;

    stepRollingClock(clockState, currentTimestamp, frameIndex === 0 ? 0 : dtSec);
    const hudFade = isOutro ? Math.max(0, 1 - outroProgress / 0.16) : 1;

    let frameVp = staticVp;
    if (cinematicCamera && tilePyramid) {
      const cam = sampleCinematicCamera(trajectory, state.timeMs, holdProgress, width, height, maxZoom);
      const pow = 2 ** cam.zoom;
      frameVp = {
        zoom: cam.zoom,
        centerWorldX: cam.worldX0 * pow,
        centerWorldY: cam.worldY0 * pow,
        width,
        height,
      };
      drawTiledMapFrame(ctx, frameVp, tilePyramid, isDarkTile, browserTone, attributionText);
    } else if (baseCanvas) {
      ctx.drawImage(baseCanvas, 0, 0);
    }

    const project = (lat: number, lon: number) => projectExportPoint(frameVp, lat, lon);

    const drawRes = drawTrajectoryScene(ctx, {
      trajectory,
      snap,
      project,
      mode: overlapMode,
      baseRgb,
      isDarkTile,
      scale,
      ripple: { stopIndex: snap.currentStopIndex, elapsedMs: arrivalElapsedMs },
    });

    if (showArrivalCard && hudFade > 0.01) {
      const stop = trajectory.stops[Math.min(snap.currentStopIndex, trajectory.stops.length - 1)];
      const pt = stop ? (drawRes.stopPoints[stop.index] ?? project(stop.lat, stop.lon)) : null;
      if (stop && pt) {
        const incoming = stop.index > 0 ? (trajectory.legs[stop.index - 1] ?? null) : null;
        ctx.save();
        ctx.globalAlpha = hudFade;
        drawArrivalCardOnCanvas(ctx, {
          stop,
          point: pt,
          width,
          height,
          scale,
          arrivalElapsedMs,
          thumb: thumbsById.get(stop.cover.id) ?? null,
          incomingDistKm: incoming ? incoming.distanceKm : null,
          incomingPassIndex: incoming ? incoming.passIndex : null,
          baseRgb,
          isDarkTile,
          lang,
          unknownPlaceLabel: labels.unknownPlace,
          visitLabel: labels.visitCount,
        });
        ctx.restore();
      }
    }

    const curStopNum = Math.min(snap.currentStopIndex + 1, trajectory.stops.length);
    const stopLabel = labels.stopProgress(curStopNum, trajectory.stops.length);
    const maxOverlapLabel =
      trajectory.maxCorridorPasses > 1 ? labels.maxOverlap(trajectory.maxCorridorPasses) : null;

    if (showDateClock && hudFade > 0.01) {
      drawRollingDateClockOnCanvas(ctx, {
        clock: clockState,
        trajectory,
        snap,
        width,
        height,
        scale,
        baseRgb,
        isDarkTile,
        lang,
        showTelemetry: showHud,
        stopLabel,
        unknownPlaceLabel: labels.unknownPlace,
        maxOverlapLabel,
        fadeAlpha: hudFade,
      });
    } else if (showHud && hudFade > 0.01) {
      drawExportHudOnCanvas(ctx, {
        trajectory,
        snap,
        width,
        height,
        scale,
        baseRgb,
        isDarkTile,
        lang,
        stopLabel,
        unknownPlaceLabel: labels.unknownPlace,
        maxOverlapLabel,
        fadeAlpha: hudFade,
      });
    }

    if (showOutro && isOutro) {
      drawEndingSummaryOnCanvas(ctx, {
        summary,
        labels: labels.outro,
        outroProgress,
        width,
        height,
        scale,
        baseRgb,
        isDarkTile,
        lang,
      });
    }
  };

  // 3A. Tauri desktop native streaming H.264 MP4 encoding
  if (isTauri && outPath) {
    const { invoke } = await import("@tauri-apps/api/core");
    sessionId = await invoke<string>("video_export_start", {
      path: outPath,
      width,
      height,
      fps,
    });

    try {
      for (let f = 0; f < totalFrames; f++) {
        if (signal.aborted) {
          await invoke("video_export_abort", { id: sessionId }).catch(() => {});
          throw new DOMException("Cancelled", "AbortError");
        }
        renderFrame(f);
        const imgData = ctx.getImageData(0, 0, width, height);
        const payload = new Uint8Array(
          imgData.data.buffer,
          imgData.data.byteOffset,
          imgData.data.byteLength,
        );
        await invoke("video_export_frame", payload, {
          headers: { id: sessionId },
        });
        const pct = 20 + Math.round(((f + 1) / totalFrames) * 76);
        onProgress({ phase: "encoding", percent: pct, frame: f + 1, totalFrames });
        if ((f & 1) === 1) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      onProgress({ phase: "finalizing", percent: 98, frame: totalFrames, totalFrames });
      await invoke("video_export_finish", { id: sessionId });
      sessionId = undefined;
      onProgress({ phase: "finalizing", percent: 100, frame: totalFrames, totalFrames });
      return { saved: true, path: outPath };
    } catch (err) {
      if (sessionId) {
        await invoke("video_export_abort", { id: sessionId }).catch(() => {});
      }
      throw err;
    }
  }

  // 3B. Browser fallback using MediaRecorder
  const mimeCandidates = [
    "video/mp4;codecs=avc1.42E01E",
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  const mimeType = mimeCandidates.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m));
  if (!mimeType) {
    throw new Error("MediaRecorder is not supported in this browser");
  }

  const stream = exportCanvas.captureStream(fps);
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: Math.min(18_000_000, width * height * 6),
  });
  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    recorder.onerror = () => reject(new Error("Video recording failed"));
  });

  recorder.start();
  const frameIntervalMs = 1000 / fps;
  const tStart = performance.now();
  for (let f = 0; f < totalFrames; f++) {
    if (signal.aborted) {
      recorder.stop();
      throw new DOMException("Cancelled", "AbortError");
    }
    renderFrame(f);
    onProgress({
      phase: "encoding",
      percent: 20 + Math.round(((f + 1) / totalFrames) * 78),
      frame: f + 1,
      totalFrames,
    });
    const target = tStart + (f + 1) * frameIntervalMs;
    const wait = target - performance.now();
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  recorder.stop();
  const blob = await stopped;
  onProgress({ phase: "finalizing", percent: 100, frame: totalFrames, totalFrames });
  const ext = mimeType.includes("mp4") ? "mp4" : "webm";
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = defaultName.replace(/\.mp4$/, `.${ext}`);
  a.click();
  URL.revokeObjectURL(href);
  return { saved: true };
}
