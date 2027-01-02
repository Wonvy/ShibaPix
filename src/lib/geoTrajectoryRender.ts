import { type MapTileProvider, mapTileUrl, thumbUrl } from "./api";
import { formatDateTime, formatLocation, shortCityName } from "./format";
import {
  computeCanonicalArc,
  computeOverlapStrokeStyle,
  easeOutCubic,
  evalQuadBezier,
  exportFrameTimeline,
  type GeoTrajectory,
  type Point2D,
  type QuadBezier,
  sliceQuadBezier,
  type TrajectoryOverlapMode,
  type TrajectoryPlaybackSnapshot,
  type TrajectoryStop,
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

  const padX = width * 0.12;
  const padTop = height * 0.17;
  const padBottom = height * 0.13;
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
  const s = Math.max(0.85, Math.min(vp.width, vp.height) / 900);
  ctx.save();
  ctx.font = `500 ${Math.round(11 * s)}px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif`;
  const cleanAttr = attributionText.replace(/<[^>]+>/g, "").replace(/&copy;/g, "©").trim();
  const tw = ctx.measureText(cleanAttr).width;
  const padH = 8 * s;
  const boxH = 20 * s;
  const bx = vp.width - tw - padH * 2 - 12 * s;
  const by = vp.height - boxH - 14 * s;
  roundRectPath(ctx, bx, by, tw + padH * 2, boxH, 6 * s);
  ctx.fillStyle = isDarkTile ? "rgba(18, 20, 24, 0.65)" : "rgba(255, 255, 255, 0.72)";
  ctx.fill();
  ctx.fillStyle = isDarkTile ? "rgba(220, 224, 232, 0.72)" : "rgba(65, 70, 80, 0.75)";
  ctx.textBaseline = "middle";
  ctx.fillText(cleanAttr, bx + padH, by + boxH * 0.5);
  ctx.restore();

  return canvas;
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
  ctx.globalAlpha = alpha;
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
  } = opts;

  const stop = traj.stops[Math.min(snap.currentStopIndex, traj.stops.length - 1)];
  if (!stop) return;

  // Cumulative distance covered so far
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

  // Bottom progress rail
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
  showArrivalCard: boolean;
  showHud: boolean;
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
    showArrivalCard,
    showHud,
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

  const vp = computeExportViewport(trajectory.stops, width, height, maxZoom, scope, currentView);
  const scale = Math.max(0.85, Math.min(width, height) / 760);
  const totalFrames = Math.max(30, Math.round(durationSec * fps));

  // 1. Bake crisp map tiles onto static background canvas
  onProgress({ phase: "tiles", percent: 0 });
  const baseCanvas = await bakeMapBackground(
    vp,
    provider,
    overlayProvider,
    maxZoom,
    browserTone,
    isDarkTile,
    attributionText,
    (r) => onProgress({ phase: "tiles", percent: Math.round(r * 12) }),
    signal,
  );
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");

  // 2. Preload unique cover thumbnails when arrival cards are enabled
  const thumbsById = new Map<string, HTMLImageElement | null>();
  if (showArrivalCard) {
    onProgress({ phase: "thumbs", percent: 12 });
    const uniqueCoverIds = [...new Set(trajectory.stops.map((s) => s.cover.id))];
    let loaded = 0;
    await runPool(
      uniqueCoverIds,
      12,
      async (id) => {
        thumbsById.set(id, await loadImageCrossOrigin(thumbUrl(id, "sm")));
        loaded += 1;
        onProgress({ phase: "thumbs", percent: 12 + Math.round((loaded / Math.max(1, uniqueCoverIds.length)) * 8) });
      },
      signal,
    );
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  }

  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = width;
  exportCanvas.height = height;
  const ctx = exportCanvas.getContext("2d", { willReadFrequently: isTauri })!;
  const project = (lat: number, lon: number) => projectExportPoint(vp, lat, lon);

  const renderFrame = (frameIndex: number) => {
    const state = exportFrameTimeline(trajectory, frameIndex, totalFrames, fps, 1.5);
    const { snap, arrivalElapsedMs } = state;

    ctx.drawImage(baseCanvas, 0, 0);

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

    if (showArrivalCard) {
      const stop = trajectory.stops[Math.min(snap.currentStopIndex, trajectory.stops.length - 1)];
      const pt = stop ? (drawRes.stopPoints[stop.index] ?? project(stop.lat, stop.lon)) : null;
      if (stop && pt) {
        const incoming = stop.index > 0 ? (trajectory.legs[stop.index - 1] ?? null) : null;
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
      }
    }

    if (showHud) {
      const curStopNum = Math.min(snap.currentStopIndex + 1, trajectory.stops.length);
      drawExportHudOnCanvas(ctx, {
        trajectory,
        snap,
        width,
        height,
        scale,
        baseRgb,
        isDarkTile,
        lang,
        stopLabel: labels.stopProgress(curStopNum, trajectory.stops.length),
        unknownPlaceLabel: labels.unknownPlace,
        maxOverlapLabel:
          trajectory.maxCorridorPasses > 1 ? labels.maxOverlap(trajectory.maxCorridorPasses) : null,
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
