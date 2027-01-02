import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  FastForward,
  Images,
  Layers,
  LocateFixed,
  MapPin,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  Route,
  SkipBack,
  SkipForward,
  X,
} from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { type GeoMediaPoint, type MapTileProvider, mapTileUrl, thumbUrl } from "../lib/api";
import { formatDateTime, formatLocation, shortCityName } from "../lib/format";
import { clusterGeoPoints, type GeoCluster } from "../lib/geoCluster";
import { isInGcj02Region, projectDisplayCoord } from "../lib/geoCoord";
import {
  buildGeoTrajectory,
  computeCanonicalArc,
  computeOverlapStrokeStyle,
  distanceToQuadBezier,
  easeOutCubic,
  evalQuadBezier,
  type GeoTrajectory,
  type QuadBezier,
  sampleTrajectoryAt,
  sliceQuadBezier,
  timeMsForStop,
  type TrajectoryOverlapMode,
  type TrajectoryPlaybackSnapshot,
  type TrajectoryStop,
} from "../lib/geoTrajectory";
import { useLang, useT } from "../lib/i18n";
import { isTauri, openExternal } from "../lib/platform";
import { useUi } from "../lib/store";
import { AudioTile } from "./AudioCard";
import { toast } from "./Toast";
import { Badge, Button, cx, IconButton, isPageShortcut, Menu, MenuItem, MenuSeparator } from "./ui";

type TileStyle = "auto" | "light" | "dark" | "voyager" | "satellite";
type MapSourcePref = "auto" | "amap" | "osm";

const MAP_STYLE_KEY = "shibapix.map.style";
const MAP_SOURCE_KEY = "shibapix.map.source";
const MAP_STRIP_COLLAPSED_KEY = "shibapix.map.stripCollapsed";
const MAP_TRAIL_OVERLAP_KEY = "shibapix.map.trailOverlap";

const TRAIL_SPEEDS = [0.5, 1, 2, 4, 8] as const;

interface TileConfig {
  provider: MapTileProvider;
  overlayProvider?: MapTileProvider;
  attribution: string;
  maxZoom: number;
  useGcj02: boolean;
  /** CSS filter fallback used only in browser preview; Tauri pre-tints tiles once in Rust. */
  browserTone?: string;
}

const AMAP_ATTR = "&copy; 高德地图 AutoNavi";
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
const ESRI_ATTR = "Tiles &copy; Esri";

function resolveTileConfig(
  style: Exclude<TileStyle, "auto">,
  source: "amap" | "osm",
): TileConfig {
  if (source === "amap") {
    switch (style) {
      case "dark":
        return {
          provider: "amap_dark",
          attribution: AMAP_ATTR,
          maxZoom: 18,
          useGcj02: true,
          browserTone: "map-dark-fallback",
        };
      case "light":
        return {
          provider: "amap_light",
          attribution: AMAP_ATTR,
          maxZoom: 18,
          useGcj02: true,
          browserTone: "map-light-fallback",
        };
      case "satellite":
        return {
          provider: "amap_sat",
          overlayProvider: "amap_label",
          attribution: AMAP_ATTR,
          maxZoom: 18,
          useGcj02: true,
        };
      case "voyager":
      default:
        return {
          provider: "amap",
          attribution: AMAP_ATTR,
          maxZoom: 18,
          useGcj02: true,
        };
    }
  }
  switch (style) {
    case "dark":
      return {
        provider: "osm_dark",
        attribution: OSM_ATTR,
        maxZoom: 19,
        useGcj02: false,
        browserTone: "map-dark-fallback",
      };
    case "light":
      return {
        provider: "osm_light",
        attribution: OSM_ATTR,
        maxZoom: 19,
        useGcj02: false,
        browserTone: "map-light-fallback",
      };
    case "satellite":
      return {
        provider: "esri_sat",
        attribution: ESRI_ATTR,
        maxZoom: 18,
        useGcj02: false,
      };
    case "voyager":
    default:
      return {
        provider: "osm",
        attribution: OSM_ATTR,
        maxZoom: 19,
        useGcj02: false,
      };
  }
}

type Rgb = [number, number, number];

function parseCssColorRgb(raw: string): Rgb {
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

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function rgbaStr(rgb: Rgb, alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`;
}

function formatDistanceKm(km: number): string {
  if (km < 1) return `${Math.max(1, Math.round(km * 1000))} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString()} km`;
}

function formatShortDate(ts: number, lang: "zh" | "en"): string {
  const d = new Date(ts * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return lang === "zh" ? `${y}/${m}/${day}` : `${y}-${m}-${day}`;
}

interface MarkerEntry {
  marker: L.Marker;
  cluster: GeoCluster;
}

interface DrawnCorridorHit {
  corridorId: number;
  passes: number;
  arc: QuadBezier;
}

interface DrawnStopHit {
  stopIndex: number;
  x: number;
  y: number;
  r: number;
}

interface HoveredCorridorInfo {
  corridorId: number;
  passes: number;
  distanceKm: number;
  labelA: string | null;
  labelB: string | null;
  x: number;
  y: number;
}

interface MapViewProps {
  points: GeoMediaPoint[];
  focusCoord: { lat: number; lon: number; mediaId?: string } | null;
  onClearFocus: () => void;
  onOpenLightbox: (mediaId: string, scopeIds?: string[]) => void;
}

export function MapView({
  points,
  focusCoord,
  onClearFocus,
  onOpenLightbox,
}: MapViewProps) {
  const t = useT();
  const lang = useLang();
  const theme = useUi((s) => s.theme);
  const accent = useUi((s) => s.accent);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);

  const rootRef = useRef<HTMLDivElement>(null);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const overlayLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const markersByIdRef = useRef<Map<string, MarkerEntry>>(new Map());
  const activeMarkerIdRef = useRef<string | null>(null);

  // Trajectory canvas & animation refs (mutated in rAF to keep 60fps with zero React re-renders).
  const trailCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasTopLeftLatLngRef = useRef<L.LatLng | null>(null);
  const canvasLayerPosRef = useRef<L.Point | null>(null);
  const isZoomAnimatingRef = useRef(false);
  const playTimeRef = useRef(0);
  const sliderRef = useRef<HTMLInputElement>(null);
  const arrivalCardWrapRef = useRef<HTMLDivElement>(null);
  const rippleRef = useRef<{ stopIndex: number; startPerfMs: number } | null>(null);
  const drawnCorridorsRef = useRef<DrawnCorridorHit[]>([]);
  const drawnStopsRef = useRef<DrawnStopHit[]>([]);
  const hoveredStopIndexRef = useRef<number | null>(null);
  const hoveredCorridorIdRef = useRef<number | null>(null);
  const lastUiStopRef = useRef<number>(-1);
  const lastUiFinishedRef = useRef<boolean>(false);
  const accentRgbRef = useRef<Rgb>([234, 74, 100]);
  const kickCanvasLoopRef = useRef<() => void>(() => {});

  const [tileStyle, setTileStyle] = useState<TileStyle>(() => {
    const saved = localStorage.getItem(MAP_STYLE_KEY);
    return saved === "light" || saved === "dark" || saved === "voyager" || saved === "satellite"
      ? saved
      : "auto";
  });
  const [sourcePref, setSourcePref] = useState<MapSourcePref>(() => {
    const saved = localStorage.getItem(MAP_SOURCE_KEY);
    return saved === "amap" || saved === "osm" ? saved : "auto";
  });
  const [stripCollapsed, setStripCollapsed] = useState<boolean>(
    () => localStorage.getItem(MAP_STRIP_COLLAPSED_KEY) === "1",
  );
  const [overlapMode, setOverlapMode] = useState<TrajectoryOverlapMode>(() => {
    const saved = localStorage.getItem(MAP_TRAIL_OVERLAP_KEY);
    return saved === "depth" || saved === "width" || saved === "both" ? saved : "both";
  });

  const [zoom, setZoom] = useState(4);
  const [bounds, setBounds] = useState<L.LatLngBounds | null>(null);
  const [selectedCluster, setSelectedCluster] = useState<GeoCluster | null>(null);
  const [activeCity, setActiveCity] = useState<string | null>(null);
  const hasAutoFittedRef = useRef(false);

  // Trajectory mode UI state
  const [trailOpen, setTrailOpen] = useState(false);
  const [trailPlaying, setTrailPlaying] = useState(false);
  const [trailSpeedIdx, setTrailSpeedIdx] = useState(1); // 1x default
  const [followCamera, setFollowCamera] = useState(false);
  const [showTrailPins, setShowTrailPins] = useState(false);
  const [activeStopIndex, setActiveStopIndex] = useState(0);
  const [trailFinished, setTrailFinished] = useState(false);
  const [arrivalPulseKey, setArrivalPulseKey] = useState(0);
  const [arrivalCardDismissed, setArrivalCardDismissed] = useState(false);
  const [arrivalCardBelow, setArrivalCardBelow] = useState(false);
  const [hoveredCorridor, setHoveredCorridor] = useState<HoveredCorridorInfo | null>(null);

  const trailSpeed = TRAIL_SPEEDS[trailSpeedIdx] ?? 1;

  const updateTileStyle = (next: TileStyle) => {
    setTileStyle(next);
    localStorage.setItem(MAP_STYLE_KEY, next);
  };
  const updateSourcePref = (next: MapSourcePref) => {
    setSourcePref(next);
    localStorage.setItem(MAP_SOURCE_KEY, next);
  };
  const toggleStripCollapsed = () => {
    setStripCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem(MAP_STRIP_COLLAPSED_KEY, next ? "1" : "0");
      return next;
    });
  };
  const updateOverlapMode = (next: TrajectoryOverlapMode) => {
    setOverlapMode(next);
    localStorage.setItem(MAP_TRAIL_OVERLAP_KEY, next);
  };

  // Detect whether most geotagged photos are inside mainland China for automatic high-detail map selection.
  const mostlyChina = useMemo(() => {
    if (points.length === 0) return lang === "zh";
    let inCn = 0;
    const step = Math.max(1, Math.floor(points.length / 200));
    let sampled = 0;
    for (let i = 0; i < points.length; i += step) {
      const p = points[i]!;
      if (isInGcj02Region(p.gps_lat, p.gps_lon)) inCn++;
      sampled++;
    }
    return sampled > 0 ? inCn * 2 >= sampled : lang === "zh";
  }, [points, lang]);

  const resolvedSource: "amap" | "osm" =
    sourcePref !== "auto" ? sourcePref : mostlyChina || lang === "zh" ? "amap" : "osm";

  const resolvedTileKey = useMemo<Exclude<TileStyle, "auto">>(() => {
    if (tileStyle !== "auto") return tileStyle;
    if (theme === "paper") return "voyager";
    if (theme === "light") return "light";
    if (theme === "system") {
      return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    }
    return "dark";
  }, [tileStyle, theme]);

  const tileCfg = useMemo(
    () => resolveTileConfig(resolvedTileKey, resolvedSource),
    [resolvedTileKey, resolvedSource],
  );
  const useGcj02 = tileCfg.useGcj02;
  const isDarkTile = resolvedTileKey === "dark" || resolvedTileKey === "satellite";

  // Refresh parsed CSS --accent RGB whenever theme or accent changes.
  useEffect(() => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--accent");
    accentRgbRef.current = parseCssColorRgb(raw);
  }, [theme, accent]);

  // Chronological trajectory with repeated-corridor aggregation.
  const trajectory = useMemo<GeoTrajectory>(
    () => buildGeoTrajectory(points, { useGcj02 }),
    [points, useGcj02],
  );

  // Refs synced with latest React values for canvas drawing & map event handlers.
  const trajectoryRef = useRef(trajectory);
  trajectoryRef.current = trajectory;
  const trailOpenRef = useRef(trailOpen);
  trailOpenRef.current = trailOpen;
  const trailPlayingRef = useRef(trailPlaying);
  trailPlayingRef.current = trailPlaying;
  const overlapModeRef = useRef(overlapMode);
  overlapModeRef.current = overlapMode;
  const isDarkTileRef = useRef(isDarkTile);
  isDarkTileRef.current = isDarkTile;
  const followCameraRef = useRef(followCamera);
  followCameraRef.current = followCamera;
  const activeStopIndexRef = useRef(activeStopIndex);
  activeStopIndexRef.current = activeStopIndex;
  const trailSpeedRef = useRef(trailSpeed);
  trailSpeedRef.current = trailSpeed;

  // Exit trail cleanly if points drop below 2 stops while open.
  useEffect(() => {
    if (trailOpen && trajectory.stops.length < 2) {
      setTrailOpen(false);
      setTrailPlaying(false);
    } else if (playTimeRef.current > trajectory.totalDurationMs) {
      playTimeRef.current = trajectory.totalDurationMs;
    }
  }, [trailOpen, trajectory]);

  // Top cities aggregated offline from reverse-geocoded coordinates for quick jumping.
  const cityBuckets = useMemo(() => {
    const map = new Map<string, { raw: string; label: string; points: GeoMediaPoint[] }>();
    for (const p of points) {
      const label = shortCityName(p.location_name, lang);
      if (!label || !p.location_name) continue;
      let entry = map.get(p.location_name);
      if (!entry) {
        entry = { raw: p.location_name, label, points: [] };
        map.set(p.location_name, entry);
      }
      entry.points.push(p);
    }
    return [...map.values()].sort((a, b) => b.points.length - a.points.length).slice(0, 14);
  }, [points, lang]);

  // Sync Arrival Card DOM position smoothly to the active stop's container pixel coordinate.
  const syncArrivalCardPosition = useCallback(() => {
    const map = mapRef.current;
    const el = arrivalCardWrapRef.current;
    const traj = trajectoryRef.current;
    if (!map || !el || !trailOpenRef.current) return;
    const stop = traj.stops[activeStopIndexRef.current];
    if (!stop) {
      el.style.visibility = "hidden";
      return;
    }
    const size = map.getSize();
    const pt = map.latLngToContainerPoint([stop.lat, stop.lon]);
    const inView = pt.x >= -40 && pt.x <= size.x + 40 && pt.y >= -40 && pt.y <= size.y + 40;
    if (!inView) {
      el.style.visibility = "hidden";
      return;
    }
    const clampedX = Math.max(126, Math.min(size.x - 126, pt.x));
    const placeBelow = pt.y < 165;
    setArrivalCardBelow((prev) => (prev === placeBelow ? prev : placeBelow));
    const y = placeBelow ? pt.y + 18 : pt.y - 16;
    el.style.visibility = "visible";
    el.style.left = `${Math.round(clampedX)}px`;
    el.style.top = `${Math.round(y)}px`;
  }, []);

  // Draw complete trajectory state onto the Leaflet overlay canvas (60fps, high-DPI).
  const drawTrajectory = useCallback(
    (nowPerfMs = performance.now()): { needsContinue: boolean; snap: TrajectoryPlaybackSnapshot } => {
      const map = mapRef.current;
      const canvas = trailCanvasRef.current;
      const traj = trajectoryRef.current;
      const snap = sampleTrajectoryAt(traj, playTimeRef.current);

      if (!map || !canvas || !trailOpenRef.current || traj.stops.length === 0) {
        if (canvas) {
          const ctx = canvas.getContext("2d");
          ctx?.clearRect(0, 0, canvas.width, canvas.height);
        }
        drawnCorridorsRef.current = [];
        drawnStopsRef.current = [];
        return { needsContinue: false, snap };
      }

      if (isZoomAnimatingRef.current) {
        return { needsContinue: true, snap };
      }

      const size = map.getSize();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.max(1, Math.round(size.x * dpr));
      const targetH = Math.max(1, Math.round(size.y * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
        canvas.style.width = `${size.x}px`;
        canvas.style.height = `${size.y}px`;
      }

      const topLeft = map.containerPointToLayerPoint([0, 0]);
      L.DomUtil.setPosition(canvas, topLeft);
      canvasTopLeftLatLngRef.current = map.containerPointToLatLng([0, 0]);
      canvasLayerPosRef.current = topLeft;

      const ctx = canvas.getContext("2d");
      if (!ctx) return { needsContinue: false, snap };

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size.x, size.y);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      const baseRgb = accentRgbRef.current;
      const dark = isDarkTileRef.current;
      const mode = overlapModeRef.current;
      const deepTarget: Rgb = dark ? [255, 226, 188] : [68, 12, 26];
      const casingColor = dark ? "rgba(8, 10, 14, 0.52)" : "rgba(255, 255, 255, 0.72)";

      // Project all stops up to the farthest reached stop (+ active leg destination if traveling).
      const maxNeededStop = Math.min(
        traj.stops.length - 1,
        snap.activeLegIndex !== null ? snap.activeLegIndex + 1 : snap.currentStopIndex,
      );
      const stopPts = new Array<{ x: number; y: number }>(maxNeededStop + 1);
      for (let i = 0; i <= maxNeededStop; i++) {
        const s = traj.stops[i]!;
        const p = map.latLngToContainerPoint([s.lat, s.lon]);
        stopPts[i] = { x: p.x, y: p.y };
      }

      // Group completed legs by corridor so repeated routes stack with deeper tone and/or wider stroke.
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
      const hovCorridor = hoveredCorridorIdRef.current;

      if (mode === "depth") {
        // Pure additive/composited depth stacking: draw every completed leg individually so exact
        // AND partially overlapping trajectories physically deepen on canvas, plus richer ink per pass.
        for (let i = 0; i < snap.completedLegs; i++) {
          const leg = traj.legs[i]!;
          const p0 = stopPts[leg.fromStopIndex]!;
          const p1 = stopPts[leg.toStopIndex]!;
          const arc = computeCanonicalArc(p0, p1);
          const passIntensity = Math.min(1, Math.log2(leg.passIndex) / 3.2);
          const strokeRgb = mixRgb(baseRgb, deepTarget, passIntensity * (dark ? 0.28 : 0.48));
          const perPassAlpha = dark ? 0.28 : 0.26;

          ctx.beginPath();
          ctx.moveTo(arc.p0.x, arc.p0.y);
          ctx.quadraticCurveTo(arc.cp.x, arc.cp.y, arc.p1.x, arc.p1.y);
          ctx.strokeStyle = rgbaStr(strokeRgb, perPassAlpha);
          ctx.lineWidth = 2.6;
          ctx.stroke();
        }
        // Record corridor hit targets (and highlight hovered corridor cleanly).
        for (const [cid, legIdxs] of corridorLegs) {
          const repLeg = traj.legs[legIdxs[legIdxs.length - 1]!]!;
          const arc = computeCanonicalArc(stopPts[repLeg.fromStopIndex]!, stopPts[repLeg.toStopIndex]!);
          corridorHits.push({ corridorId: cid, passes: legIdxs.length, arc });
          if (hovCorridor === cid) {
            ctx.beginPath();
            ctx.moveTo(arc.p0.x, arc.p0.y);
            ctx.quadraticCurveTo(arc.cp.x, arc.cp.y, arc.p1.x, arc.p1.y);
            ctx.strokeStyle = rgbaStr(baseRgb, 0.35);
            ctx.lineWidth = 8.5;
            ctx.stroke();
            ctx.strokeStyle = rgbaStr(mixRgb(baseRgb, deepTarget, 0.45), 0.96);
            ctx.lineWidth = 3.2;
            ctx.stroke();
          }
        }
      } else {
        // "width" or "both": draw corridors sorted ascending by pass count so busiest routes rise on top.
        const sortedCorridors = [...corridorLegs.entries()].sort((a, b) => a[1].length - b[1].length);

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

          // Draw any distinct local branches (when zoomed in so endpoints are >14px apart on screen).
          for (let j = 0; j < legIdxs.length - 1; j++) {
            const leg = traj.legs[legIdxs[j]!]!;
            const lf = stopPts[leg.fromStopIndex]!;
            const lt = stopPts[leg.toStopIndex]!;
            const sameDir =
              Math.hypot(lf.x - repFrom.x, lf.y - repFrom.y) <= 14 &&
              Math.hypot(lt.x - repTo.x, lt.y - repTo.y) <= 14;
            const revDir =
              !sameDir &&
              Math.hypot(lf.x - repTo.x, lf.y - repTo.y) <= 14 &&
              Math.hypot(lt.x - repFrom.x, lt.y - repFrom.y) <= 14;
            if (sameDir || revDir) continue;
            const bArc = computeCanonicalArc(lf, lt);
            ctx.beginPath();
            ctx.moveTo(bArc.p0.x, bArc.p0.y);
            ctx.quadraticCurveTo(bArc.cp.x, bArc.cp.y, bArc.p1.x, bArc.p1.y);
            ctx.strokeStyle = rgbaStr(baseRgb, mode === "both" ? 0.34 : 0.55);
            ctx.lineWidth = 1.9;
            ctx.stroke();
          }

          ctx.beginPath();
          ctx.moveTo(repArc.p0.x, repArc.p0.y);
          ctx.quadraticCurveTo(repArc.cp.x, repArc.cp.y, repArc.p1.x, repArc.p1.y);

          if (isHovered) {
            ctx.strokeStyle = rgbaStr(baseRgb, 0.32);
            ctx.lineWidth = style.lineWidth + 7;
            ctx.stroke();
          } else if (passes >= 2) {
            // Crisp cartographic casing underneath thickened corridors.
            ctx.strokeStyle = casingColor;
            ctx.lineWidth = style.lineWidth + 2.2;
            ctx.stroke();
          }

          ctx.strokeStyle = rgbaStr(strokeRgb, isHovered ? Math.min(1, style.alpha + 0.18) : style.alpha);
          ctx.lineWidth = isHovered ? style.lineWidth + 1.2 : style.lineWidth;
          ctx.stroke();

          // Subtle luminous / deep core for high-frequency corridors (3+ passes).
          if (passes >= 3 && mode === "both") {
            const coreRgb = dark ? mixRgb(baseRgb, [255, 245, 232], 0.55) : mixRgb(baseRgb, [45, 6, 16], 0.55);
            ctx.strokeStyle = rgbaStr(coreRgb, dark ? 0.55 : 0.38);
            ctx.lineWidth = Math.max(1.2, style.lineWidth * 0.28);
            ctx.stroke();
          }
        }
      }

      drawnCorridorsRef.current = corridorHits;

      // Active traveling leg + luminous comet tail + directional head
      if (snap.activeLegIndex !== null) {
        const leg = traj.legs[snap.activeLegIndex]!;
        const fromPt = stopPts[leg.fromStopIndex]!;
        const toPt = stopPts[leg.toStopIndex]!;
        const fullArc = computeCanonicalArc(fromPt, toPt);
        const tProg = snap.activeLegProgress;
        const partial = sliceQuadBezier(fullArc, 0, tProg);

        // Active path drawn so far
        ctx.beginPath();
        ctx.moveTo(partial.p0.x, partial.p0.y);
        ctx.quadraticCurveTo(partial.cp.x, partial.cp.y, partial.p1.x, partial.p1.y);
        ctx.strokeStyle = rgbaStr(baseRgb, 0.24);
        ctx.lineWidth = 7;
        ctx.stroke();
        ctx.strokeStyle = rgbaStr(baseRgb, 0.92);
        ctx.lineWidth = 3;
        ctx.stroke();

        // Bright comet tail behind moving head
        const tailStart = Math.max(0, tProg - 0.32);
        if (tProg > 0.01) {
          const tail = sliceQuadBezier(fullArc, tailStart, tProg);
          ctx.beginPath();
          ctx.moveTo(tail.p0.x, tail.p0.y);
          ctx.quadraticCurveTo(tail.cp.x, tail.cp.y, tail.p1.x, tail.p1.y);
          ctx.strokeStyle = dark ? "rgba(255, 255, 255, 0.82)" : rgbaStr(mixRgb(baseRgb, [255, 255, 255], 0.45), 0.9);
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }

        const { point: head, angle } = evalQuadBezier(fullArc, tProg);
        // Outer glow halo
        ctx.beginPath();
        ctx.arc(head.x, head.y, 11.5, 0, Math.PI * 2);
        ctx.fillStyle = rgbaStr(baseRgb, 0.24);
        ctx.fill();

        // Accent beacon ring
        ctx.beginPath();
        ctx.arc(head.x, head.y, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = rgbaStr(baseRgb, 1);
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.stroke();

        // Subtle forward directional chevron
        const tipDist = 11;
        ctx.save();
        ctx.translate(head.x, head.y);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.moveTo(tipDist, 0);
        ctx.lineTo(tipDist - 4.5, -3.2);
        ctx.lineTo(tipDist - 4.5, 3.2);
        ctx.closePath();
        ctx.fillStyle = dark ? "#ffffff" : rgbaStr(baseRgb, 0.95);
        ctx.fill();
        ctx.restore();
      }

      // Visited stop nodes (deduplicated visually by keeping latest stop per screen position, active on top)
      const reachedStopCount = snap.completedLegs + 1;
      const stopHits: DrawnStopHit[] = [];
      const hovStop = hoveredStopIndexRef.current;

      for (let i = 0; i < reachedStopCount && i < stopPts.length; i++) {
        const pt = stopPts[i]!;
        const stop = traj.stops[i]!;
        const isCurrent = i === snap.currentStopIndex && snap.activeLegIndex === null;
        const isHovered = i === hovStop;
        const baseR = 3.6 + Math.min(2.8, Math.log2(stop.items.length + 1) * 0.68);
        const r = isCurrent ? baseR + 2 : isHovered ? baseR + 1.8 : baseR;
        stopHits.push({ stopIndex: i, x: pt.x, y: pt.y, r: Math.max(10, r + 6) });

        if (isHovered || isCurrent) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r + 5.5, 0, Math.PI * 2);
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
        ctx.lineWidth = isCurrent ? 2.6 : 1.75;
        ctx.stroke();
      }
      drawnStopsRef.current = stopHits;

      // Expanding sonar ripple arrival animation when reaching a different location
      let needsContinue = false;
      const ripple = rippleRef.current;
      if (ripple && ripple.stopIndex < stopPts.length) {
        const elapsed = (nowPerfMs - ripple.startPerfMs) / 880;
        if (elapsed >= 0 && elapsed < 1) {
          needsContinue = true;
          const pt = stopPts[ripple.stopIndex]!;

          // Soft flash burst
          const flashT = Math.min(1, elapsed * 1.8);
          const flashR = 6 + easeOutCubic(flashT) * 20;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, flashR, 0, Math.PI * 2);
          ctx.fillStyle = rgbaStr(baseRgb, (1 - flashT) * 0.28);
          ctx.fill();

          // Primary sonar ring
          const p1 = easeOutCubic(elapsed);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 7 + p1 * 38, 0, Math.PI * 2);
          ctx.strokeStyle = rgbaStr(baseRgb, (1 - p1) * 0.88);
          ctx.lineWidth = Math.max(0.8, 2.8 * (1 - p1 * 0.72));
          ctx.stroke();

          // Secondary staggered sonar ring
          if (elapsed > 0.18) {
            const p2 = easeOutCubic((elapsed - 0.18) / 0.82);
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 6 + p2 * 28, 0, Math.PI * 2);
            ctx.strokeStyle = dark
              ? `rgba(255, 255, 255, ${((1 - p2) * 0.7).toFixed(3)})`
              : rgbaStr(baseRgb, (1 - p2) * 0.65);
            ctx.lineWidth = Math.max(0.7, 2.1 * (1 - p2 * 0.7));
            ctx.stroke();
          }

          // Popping center dot
          const pop = Math.sin(Math.min(1, elapsed * 2.4) * Math.PI);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 5.5 + pop * 2.4, 0, Math.PI * 2);
          ctx.fillStyle = "#ffffff";
          ctx.fill();
          ctx.strokeStyle = rgbaStr(baseRgb, 1);
          ctx.lineWidth = 2.6;
          ctx.stroke();
        } else if (elapsed >= 1) {
          rippleRef.current = null;
        }
      }

      ctx.restore();
      return { needsContinue, snap };
    },
    [],
  );

  // Sync slider DOM bar directly without React re-renders.
  const syncSliderDom = useCallback((normalized: number) => {
    const el = sliderRef.current;
    if (!el) return;
    const pct = Math.max(0, Math.min(100, normalized * 100));
    el.value = String(Math.round(pct * 10));
    el.style.setProperty("--fill", `${pct.toFixed(2)}%`);
  }, []);

  // Gentle camera follow helper when user enables "视角跟随".
  const followPointIfNeeded = useCallback((lat: number, lon: number, forceCenter = false) => {
    const map = mapRef.current;
    if (!map || !followCameraRef.current) return;
    const size = map.getSize();
    const pt = map.latLngToContainerPoint([lat, lon]);
    const marginX = size.x * 0.16;
    const marginY = size.y * 0.2;
    const outside =
      pt.x < marginX || pt.x > size.x - marginX || pt.y < marginY || pt.y > size.y - marginY;
    if (forceCenter || outside) {
      map.panTo([lat, lon], { animate: true, duration: 0.45, easeLinearity: 0.35 });
    }
  }, []);

  // Trigger a stop arrival ripple & card pop-in.
  const triggerArrivalAt = useCallback(
    (stopIndex: number, panIfFollowing: boolean) => {
      rippleRef.current = { stopIndex, startPerfMs: performance.now() };
      lastUiStopRef.current = stopIndex;
      activeStopIndexRef.current = stopIndex;
      setActiveStopIndex(stopIndex);
      setArrivalPulseKey((k) => k + 1);
      if (panIfFollowing) {
        const stop = trajectoryRef.current.stops[stopIndex];
        if (stop) followPointIfNeeded(stop.lat, stop.lon, false);
      }
      kickCanvasLoopRef.current();
      requestAnimationFrame(() => syncArrivalCardPosition());
    },
    [followPointIfNeeded, syncArrivalCardPosition],
  );

  // Initialize Leaflet map once with smooth wheel zoom, canvas renderer & trajectory pane.
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [34.5, 108.9],
      zoom: 4,
      zoomControl: false,
      attributionControl: true,
      worldCopyJump: true,
      preferCanvas: true,
      wheelDebounceTime: 80,
      wheelPxPerZoomLevel: 90,
      zoomSnap: 1,
      zoomDelta: 1,
      inertiaDeceleration: 3200,
    });

    const trajPane = map.createPane("trajectoryPane");
    trajPane.style.zIndex = "450";
    trajPane.style.pointerEvents = "none";

    const canvas = document.createElement("canvas");
    canvas.className = "leaflet-zoom-animated";
    canvas.style.position = "absolute";
    canvas.style.pointerEvents = "none";
    trajPane.appendChild(canvas);
    trailCanvasRef.current = canvas;

    const markers = L.layerGroup().addTo(map);
    mapRef.current = map;
    markersLayerRef.current = markers;

    let rafId = 0;
    const syncViewport = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!mapRef.current) return;
        setZoom(map.getZoom());
        setBounds(map.getBounds());
      });
    };

    const onMoveOrResize = () => {
      if (trailOpenRef.current && !isZoomAnimatingRef.current) {
        drawTrajectory();
        syncArrivalCardPosition();
      }
    };

    const onZoomAnim = (e: L.ZoomAnimEvent) => {
      if (!trailOpenRef.current || !canvasTopLeftLatLngRef.current || !canvasLayerPosRef.current) return;
      isZoomAnimatingRef.current = true;
      const scale = map.getZoomScale(e.zoom);
      const size = map.getSize();
      const newOrigin = map.project(e.center, e.zoom).subtract(size.divideBy(2));
      const newContainerPt = map.project(canvasTopLeftLatLngRef.current, e.zoom).subtract(newOrigin);
      const offset = newContainerPt.add(canvasLayerPosRef.current);
      L.DomUtil.setTransform(canvas, offset, scale);
    };

    const onZoomEnd = () => {
      isZoomAnimatingRef.current = false;
      syncViewport();
      if (trailOpenRef.current) {
        drawTrajectory();
        syncArrivalCardPosition();
      }
    };

    map.on("move", onMoveOrResize);
    map.on("resize", onMoveOrResize);
    map.on("zoomanim", onZoomAnim);
    map.on("moveend", syncViewport);
    map.on("zoomend", onZoomEnd);
    syncViewport();

    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
      onMoveOrResize();
    });
    ro.observe(el);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      markersByIdRef.current.clear();
      activeMarkerIdRef.current = null;
      trailCanvasRef.current = null;
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      overlayLayerRef.current = null;
      markersLayerRef.current = null;
    };
  }, [drawTrajectory, syncArrivalCardPosition]);

  // Toggle Leaflet photo cluster pins cleanly when entering/exiting trajectory mode.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markerPane = map.getPane("markerPane");
    if (markerPane) {
      markerPane.style.display = trailOpen && !showTrailPins ? "none" : "";
    }
  }, [trailOpen, showTrailPins]);

  // Keep Arrival Card aligned whenever it mounts or active stop updates.
  useEffect(() => {
    if (!trailOpen || arrivalCardDismissed) return;
    syncArrivalCardPosition();
  }, [trailOpen, activeStopIndex, arrivalCardDismissed, trajectory, syncArrivalCardPosition]);

  // Main 60fps animation & ripple driver loop when trajectory mode is open.
  useEffect(() => {
    if (!trailOpen) {
      kickCanvasLoopRef.current = () => {};
      drawTrajectory();
      setHoveredCorridor(null);
      return;
    }

    let rafId = 0;
    let lastPerf = performance.now();

    const step = (now: number) => {
      rafId = 0;
      const dt = Math.min(80, Math.max(0, now - lastPerf));
      lastPerf = now;
      const traj = trajectoryRef.current;

      if (trailPlayingRef.current && traj.totalDurationMs > 0) {
        playTimeRef.current = Math.min(
          traj.totalDurationMs,
          playTimeRef.current + dt * trailSpeedRef.current,
        );
      }

      const { needsContinue, snap } = drawTrajectory(now);
      syncSliderDom(snap.normalizedProgress);

      if (snap.currentStopIndex !== lastUiStopRef.current) {
        triggerArrivalAt(snap.currentStopIndex, trailPlayingRef.current);
      } else {
        syncArrivalCardPosition();
      }

      if (snap.finished !== lastUiFinishedRef.current) {
        lastUiFinishedRef.current = snap.finished;
        setTrailFinished(snap.finished);
        if (snap.finished && trailPlayingRef.current) {
          trailPlayingRef.current = false;
          setTrailPlaying(false);
        }
      }

      if (trailPlayingRef.current || needsContinue) {
        rafId = requestAnimationFrame(step);
      }
    };

    const kick = () => {
      if (rafId) return;
      lastPerf = performance.now();
      rafId = requestAnimationFrame(step);
    };
    kickCanvasLoopRef.current = kick;
    kick();

    return () => {
      kickCanvasLoopRef.current = () => {};
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    trailOpen,
    trailPlaying,
    overlapMode,
    isDarkTile,
    trajectory,
    accent,
    drawTrajectory,
    syncSliderDom,
    syncArrivalCardPosition,
    triggerArrivalAt,
  ]);

  // Interactive hover & click hit-testing on stop nodes and repeated route corridors during Trajectory Mode.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !trailOpen) return;
    const container = map.getContainer();

    const onMouseMove = (e: L.LeafletMouseEvent) => {
      const { x, y } = e.containerPoint;
      let hitStop: number | null = null;
      let bestStopDist = Infinity;
      for (const s of drawnStopsRef.current) {
        const d = Math.hypot(x - s.x, y - s.y);
        if (d <= s.r && d < bestStopDist) {
          bestStopDist = d;
          hitStop = s.stopIndex;
        }
      }

      let hitCorridor: DrawnCorridorHit | null = null;
      if (hitStop === null) {
        let bestArcDist = 9;
        for (const c of drawnCorridorsRef.current) {
          const d = distanceToQuadBezier({ x, y }, c.arc);
          if (d < bestArcDist) {
            bestArcDist = d;
            hitCorridor = c;
          }
        }
      }

      const prevStop = hoveredStopIndexRef.current;
      const prevCorridor = hoveredCorridorIdRef.current;
      hoveredStopIndexRef.current = hitStop;
      hoveredCorridorIdRef.current = hitCorridor ? hitCorridor.corridorId : null;
      container.style.cursor = hitStop !== null || hitCorridor !== null ? "pointer" : "";

      if (hitCorridor) {
        const cor = trajectoryRef.current.corridors[hitCorridor.corridorId];
        if (cor) {
          const size = map.getSize();
          setHoveredCorridor({
            corridorId: cor.id,
            passes: hitCorridor.passes,
            distanceKm: cor.distanceKm,
            labelA: cor.labelA,
            labelB: cor.labelB,
            x: Math.max(96, Math.min(size.x - 96, x)),
            y: Math.max(76, y),
          });
        }
      } else if (prevCorridor !== null) {
        setHoveredCorridor(null);
      }

      if ((prevStop !== hitStop || prevCorridor !== hoveredCorridorIdRef.current) && !trailPlayingRef.current) {
        drawTrajectory();
      }
    };

    const onMouseOut = () => {
      if (hoveredStopIndexRef.current !== null || hoveredCorridorIdRef.current !== null) {
        hoveredStopIndexRef.current = null;
        hoveredCorridorIdRef.current = null;
        container.style.cursor = "";
        setHoveredCorridor(null);
        if (!trailPlayingRef.current) drawTrajectory();
      }
    };

    const onClick = (e: L.LeafletMouseEvent) => {
      const { x, y } = e.containerPoint;
      let hitStop: number | null = null;
      let bestStopDist = Infinity;
      for (const s of drawnStopsRef.current) {
        const d = Math.hypot(x - s.x, y - s.y);
        if (d <= s.r && d < bestStopDist) {
          bestStopDist = d;
          hitStop = s.stopIndex;
        }
      }
      if (hitStop === null) return;
      const traj = trajectoryRef.current;
      const tMs = timeMsForStop(traj, hitStop);
      playTimeRef.current = tMs;
      trailPlayingRef.current = false;
      setTrailPlaying(false);
      setArrivalCardDismissed(false);
      lastUiFinishedRef.current = hitStop >= traj.stops.length - 1;
      setTrailFinished(lastUiFinishedRef.current);
      triggerArrivalAt(hitStop, false);
      syncSliderDom(traj.totalDurationMs > 0 ? tMs / traj.totalDurationMs : 1);
      drawTrajectory();
    };

    map.on("mousemove", onMouseMove);
    map.on("mouseout", onMouseOut);
    map.on("click", onClick);
    return () => {
      map.off("mousemove", onMouseMove);
      map.off("mouseout", onMouseOut);
      map.off("click", onClick);
      container.style.cursor = "";
      hoveredStopIndexRef.current = null;
      hoveredCorridorIdRef.current = null;
    };
  }, [trailOpen, drawTrajectory, syncSliderDom, triggerArrivalAt]);

  // Swap tile layer cleanly when theme, style, or map provider changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }
    if (overlayLayerRef.current) {
      map.removeLayer(overlayLayerRef.current);
      overlayLayerRef.current = null;
    }
    const baseOpts: L.TileLayerOptions = {
      attribution: tileCfg.attribution,
      maxZoom: tileCfg.maxZoom,
      // Avoid firing dozens of transient intermediate-zoom fetches while wheel-zooming.
      updateWhenZooming: false,
      updateWhenIdle: true,
      keepBuffer: 4,
      className: !isTauri ? tileCfg.browserTone : undefined,
    };
    const layer = L.tileLayer(mapTileUrl(tileCfg.provider), baseOpts).addTo(map);
    tileLayerRef.current = layer;

    if (tileCfg.overlayProvider) {
      const overlay = L.tileLayer(mapTileUrl(tileCfg.overlayProvider), {
        maxZoom: tileCfg.maxZoom,
        updateWhenZooming: false,
        updateWhenIdle: true,
        keepBuffer: 4,
        opacity: 0.9,
      }).addTo(map);
      overlayLayerRef.current = overlay;
    }
  }, [tileCfg]);

  // Auto-fit bounds once when geotagged points first arrive.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || points.length === 0 || hasAutoFittedRef.current) return;
    hasAutoFittedRef.current = true;
    const latLngs = points.map((p) => projectDisplayCoord(p.gps_lat, p.gps_lon, useGcj02));
    if (latLngs.length === 1) {
      map.setView(latLngs[0]!, 14);
    } else {
      map.fitBounds(L.latLngBounds(latLngs), { padding: [64, 64], maxZoom: 14 });
    }
  }, [points, useGcj02]);

  // Fly to a specific photo coordinate when navigated from Inspector.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusCoord) return;
    hasAutoFittedRef.current = true;
    const [lat, lon] = projectDisplayCoord(focusCoord.lat, focusCoord.lon, useGcj02);
    map.flyTo([lat, lon], 16, { duration: 0.65 });
    onClearFocus();
  }, [focusCoord, onClearFocus, useGcj02]);

  // Pre-filter points within padded viewport bounds in display CRS before clustering.
  const visiblePoints = useMemo(() => {
    if (!bounds) return points;
    const padded = bounds.pad(0.25);
    const s = padded.getSouth();
    const n = padded.getNorth();
    const w = padded.getWest();
    const e = padded.getEast();
    const out: GeoMediaPoint[] = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      const [lat, lon] = projectDisplayCoord(p.gps_lat, p.gps_lon, useGcj02);
      if (lat >= s && lat <= n && lon >= w && lon <= e) {
        out.push(p);
      }
    }
    return out;
  }, [points, bounds, useGcj02]);

  const clusters = useMemo(
    () => clusterGeoPoints(visiblePoints, zoom, 56, useGcj02),
    [visiblePoints, zoom, useGcj02],
  );

  // Incremental keyed marker reconciliation: only add/remove changed clusters instead of clearing
  // and recreating every DOM node & thumbnail <img> on every pan/zoom/click.
  useEffect(() => {
    const layer = markersLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;

    const existing = markersByIdRef.current;
    const nextIds = new Set<string>();
    for (const c of clusters) nextIds.add(c.id);

    for (const [id, entry] of existing) {
      if (!nextIds.has(id)) {
        layer.removeLayer(entry.marker);
        existing.delete(id);
      }
    }

    const activeId = activeMarkerIdRef.current;
    for (const cluster of clusters) {
      const found = existing.get(cluster.id);
      if (found) {
        found.cluster = cluster;
        const pos = found.marker.getLatLng();
        if (Math.abs(pos.lat - cluster.lat) > 1e-6 || Math.abs(pos.lng - cluster.lon) > 1e-6) {
          found.marker.setLatLng([cluster.lat, cluster.lon]);
        }
        continue;
      }

      const count = cluster.items.length;
      const isActive = activeId === cluster.id;
      const inner =
        cluster.cover.media_type === "audio"
          ? `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:var(--accent-soft);color:var(--accent)"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/></svg></div>`
          : `<img src="${thumbUrl(cluster.cover.id, "sm")}" alt="" loading="lazy" decoding="async" />`;
      const html = `
        <div class="shiba-map-pin ${isActive ? "is-active" : ""}" data-map-media-id="${cluster.cover.id}">
          <div class="shiba-map-pin-frame">
            ${inner}
          </div>
          ${count > 1 ? `<span class="shiba-map-pin-badge">${count > 999 ? "999+" : count}</span>` : ""}
          <span class="shiba-map-pin-tip"></span>
        </div>
      `;

      const icon = L.divIcon({
        html,
        className: "shiba-map-icon",
        iconSize: [52, 58],
        iconAnchor: [26, 56],
      });

      const marker = L.marker([cluster.lat, cluster.lon], {
        icon,
        zIndexOffset: isActive ? 500 : 0,
      });
      const entry: MarkerEntry = { marker, cluster };
      marker.on("click", () => {
        const cur = entry.cluster;
        const n = cur.items.length;
        const maxZ = map.getMaxZoom() || 18;
        if (n === 1) {
          setSelectedCluster(cur);
          setInspectorOpen(useUi.getState().inspectorOpen, cur.cover.id);
        } else if (
          map.getZoom() < Math.min(18, maxZ) &&
          (cur.bounds.maxLat - cur.bounds.minLat > 0.00012 ||
            cur.bounds.maxLon - cur.bounds.minLon > 0.00012)
        ) {
          map.fitBounds(
            [
              [cur.bounds.minLat, cur.bounds.minLon],
              [cur.bounds.maxLat, cur.bounds.maxLon],
            ],
            { padding: [80, 80], maxZoom: Math.min(18, maxZ), animate: true, duration: 0.45 },
          );
          setSelectedCluster(cur);
        } else {
          setSelectedCluster(cur);
        }
      });
      marker.addTo(layer);
      existing.set(cluster.id, entry);
    }
  }, [clusters, setInspectorOpen]);

  // O(1) active-pin highlight toggle without recreating any markers.
  useEffect(() => {
    const prevId = activeMarkerIdRef.current;
    const nextId = selectedCluster?.id ?? null;
    if (prevId === nextId) return;

    const map = markersByIdRef.current;
    if (prevId) {
      const prev = map.get(prevId);
      if (prev) {
        prev.marker.getElement()?.querySelector(".shiba-map-pin")?.classList.remove("is-active");
        prev.marker.setZIndexOffset(0);
      }
    }
    if (nextId) {
      const next = map.get(nextId);
      if (next) {
        next.marker.getElement()?.querySelector(".shiba-map-pin")?.classList.add("is-active");
        next.marker.setZIndexOffset(500);
      }
    }
    activeMarkerIdRef.current = nextId;
  }, [selectedCluster]);

  const fitAll = () => {
    const map = mapRef.current;
    if (!map || points.length === 0) return;
    const latLngs = points.map((p) => projectDisplayCoord(p.gps_lat, p.gps_lon, useGcj02));
    if (latLngs.length === 1) {
      map.flyTo(latLngs[0]!, 14, { duration: 0.5 });
    } else {
      map.fitBounds(L.latLngBounds(latLngs), { padding: [64, 64], maxZoom: 14 });
    }
    setSelectedCluster(null);
    setActiveCity(null);
  };

  const focusCity = (bucket: { raw: string; label: string; points: GeoMediaPoint[] }) => {
    const map = mapRef.current;
    if (!map || bucket.points.length === 0) return;
    setActiveCity(bucket.raw);
    const latLngs = bucket.points.map((p) => projectDisplayCoord(p.gps_lat, p.gps_lon, useGcj02));
    if (latLngs.length === 1) {
      map.flyTo(latLngs[0]!, 14, { duration: 0.5 });
    } else {
      map.fitBounds(L.latLngBounds(latLngs), { padding: [72, 72], maxZoom: 15 });
    }
    setSelectedCluster(null);
  };

  // Trajectory control actions
  const enterTrailMode = () => {
    if (trajectory.stops.length < 2) {
      toast(t("map.trailNeedMore"));
      return;
    }
    const map = mapRef.current;
    if (map) {
      const latLngs = trajectory.stops.map((s) => [s.lat, s.lon] as [number, number]);
      map.fitBounds(L.latLngBounds(latLngs), {
        paddingTopLeft: [72, 108],
        paddingBottomRight: [72, stripCollapsed ? 148 : 230],
        maxZoom: 14,
      });
    }
    setSelectedCluster(null);
    setActiveCity(null);
    setArrivalCardDismissed(false);
    playTimeRef.current = 0;
    lastUiStopRef.current = 0;
    activeStopIndexRef.current = 0;
    lastUiFinishedRef.current = false;
    setTrailFinished(false);
    setActiveStopIndex(0);
    trailOpenRef.current = true;
    trailPlayingRef.current = true;
    setTrailOpen(true);
    setTrailPlaying(true);
    rippleRef.current = { stopIndex: 0, startPerfMs: performance.now() };
    setArrivalPulseKey((k) => k + 1);
  };

  const exitTrailMode = useCallback(() => {
    trailOpenRef.current = false;
    trailPlayingRef.current = false;
    setTrailPlaying(false);
    setTrailOpen(false);
    setHoveredCorridor(null);
    rippleRef.current = null;
  }, []);

  const toggleTrailPlay = useCallback(() => {
    if (trailPlayingRef.current) {
      trailPlayingRef.current = false;
      setTrailPlaying(false);
      return;
    }
    const traj = trajectoryRef.current;
    if (lastUiFinishedRef.current || playTimeRef.current >= traj.totalDurationMs) {
      playTimeRef.current = 0;
      lastUiStopRef.current = 0;
      activeStopIndexRef.current = 0;
      lastUiFinishedRef.current = false;
      setTrailFinished(false);
      setActiveStopIndex(0);
      setArrivalCardDismissed(false);
      rippleRef.current = { stopIndex: 0, startPerfMs: performance.now() };
      setArrivalPulseKey((k) => k + 1);
    }
    setArrivalCardDismissed(false);
    trailPlayingRef.current = true;
    setTrailPlaying(true);
  }, []);

  const jumpToStop = (idx: number) => {
    const clamped = Math.max(0, Math.min(trajectory.stops.length - 1, idx));
    const tMs = timeMsForStop(trajectory, clamped);
    playTimeRef.current = tMs;
    trailPlayingRef.current = false;
    setTrailPlaying(false);
    setArrivalCardDismissed(false);
    lastUiFinishedRef.current = clamped >= trajectory.stops.length - 1;
    setTrailFinished(lastUiFinishedRef.current);
    triggerArrivalAt(clamped, true);
    syncSliderDom(trajectory.totalDurationMs > 0 ? tMs / trajectory.totalDurationMs : 1);
    drawTrajectory();
  };

  const showAllTrail = () => {
    const lastIdx = Math.max(0, trajectory.stops.length - 1);
    playTimeRef.current = trajectory.totalDurationMs;
    trailPlayingRef.current = false;
    setTrailPlaying(false);
    lastUiFinishedRef.current = true;
    setTrailFinished(true);
    setArrivalCardDismissed(false);
    triggerArrivalAt(lastIdx, false);
    syncSliderDom(1);
    drawTrajectory();
  };

  const scrubTrail = (ratio: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    playTimeRef.current = clamped * trajectory.totalDurationMs;
    trailPlayingRef.current = false;
    setTrailPlaying(false);
    setArrivalCardDismissed(false);
    const snap = sampleTrajectoryAt(trajectory, playTimeRef.current);
    lastUiFinishedRef.current = snap.finished;
    setTrailFinished(snap.finished);
    if (snap.currentStopIndex !== lastUiStopRef.current) {
      triggerArrivalAt(snap.currentStopIndex, false);
    }
    syncSliderDom(clamped);
    drawTrajectory();
    syncArrivalCardPosition();
  };

  const activeStop: TrajectoryStop | null =
    trailOpen && trajectory.stops.length > 0
      ? (trajectory.stops[Math.min(activeStopIndex, trajectory.stops.length - 1)] ?? null)
      : null;
  const deferredActiveStop = useDeferredValue(activeStop);

  // Defer strip updates slightly so zooming/panning never waits on rendering 60 strip thumbnails.
  const deferredVisiblePoints = useDeferredValue(visiblePoints);
  const stripItems = useMemo(() => {
    if (trailOpen && deferredActiveStop && !selectedCluster) {
      return deferredActiveStop.items.slice(0, 120);
    }
    if (selectedCluster) return selectedCluster.items.slice(0, 120);
    if (activeCity) return points.filter((p) => p.location_name === activeCity).slice(0, 80);
    return deferredVisiblePoints.slice(0, 60);
  }, [trailOpen, deferredActiveStop, selectedCluster, activeCity, points, deferredVisiblePoints]);

  const activePlaceLabel = selectedCluster
    ? formatLocation(selectedCluster.cover.location_name, lang)
    : trailOpen && activeStop
      ? formatLocation(activeStop.locationName, lang)
      : activeCity
        ? formatLocation(activeCity, lang)
        : null;

  // Spacebar quick preview & Escape to exit trajectory mode.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      if (ui.lightboxMediaId || ui.slideshow || ui.studio || ui.editing || !isPageShortcut(e)) return;
      if (e.key === "Escape" && trailOpenRef.current) {
        e.preventDefault();
        exitTrailMode();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.key !== " ") return;
      const root = rootRef.current;
      const hoveredStrip = root?.querySelector<HTMLElement>("[data-media-id]:hover")?.dataset.mediaId;
      const hoveredPin = root?.querySelector<HTMLElement>("[data-map-media-id]:hover")?.dataset.mapMediaId;
      const hovered = hoveredStrip ?? hoveredPin;
      const target = e.target as HTMLElement | null;
      const keyboardControl = Boolean(
        target?.matches("button:focus-visible, a:focus-visible, [role=slider], input[type=range]"),
      );
      if (keyboardControl && !hovered) return;
      if (trailOpenRef.current && !hovered) {
        e.preventDefault();
        toggleTrailPlay();
        return;
      }
      const id = hovered ?? selectedCluster?.cover.id ?? stripItems[0]?.id;
      if (!id) return;
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
      setInspectorOpen(ui.inspectorOpen, id);
      const scope =
        selectedCluster && selectedCluster.items.some((x) => x.id === id)
          ? selectedCluster.items.map((x) => x.id)
          : (visiblePoints.length > 0 ? visiblePoints : points).map((x) => x.id);
      onOpenLightbox(id, scope);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedCluster, stripItems, visiblePoints, points, onOpenLightbox, setInspectorOpen, exitTrailMode, toggleTrailPlay]);

  const activeLegIncoming =
    activeStop && activeStop.index > 0 ? (trajectory.legs[activeStop.index - 1] ?? null) : null;

  return (
    <div ref={rootRef} className="relative isolate z-0 flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">
      {/* Leaflet Canvas */}
      <div
        ref={mapContainerRef}
        onClick={(e) => {
          // The credits link to web pages, which must not replace the app.
          const link = (e.target as Element).closest<HTMLAnchorElement>(".leaflet-control-attribution a");
          if (link) {
            e.preventDefault();
            void openExternal(link.href);
          }
        }}
        className="size-full flex-1"
      />

      {/* Animated Arrival Photo Card anchored over the active stop */}
      {trailOpen && activeStop && !arrivalCardDismissed && (
        <div
          ref={arrivalCardWrapRef}
          className="pointer-events-none absolute left-0 top-0 z-[405]"
          style={{ visibility: "hidden" }}
        >
          <div
            key={`${activeStop.index}-${arrivalPulseKey}`}
            className={cx(
              "map-surface pointer-events-auto relative flex w-[238px] items-center gap-2.5 rounded-xl p-2 shadow-pop",
              arrivalCardBelow ? "shiba-arrival-card-below" : "shiba-arrival-card",
            )}
          >
            <button
              type="button"
              onClick={() => {
                setInspectorOpen(useUi.getState().inspectorOpen, activeStop.cover.id);
                onOpenLightbox(
                  activeStop.cover.id,
                  activeStop.items.map((x) => x.id),
                );
              }}
              className="group relative size-12 shrink-0 overflow-hidden rounded-lg bg-surface"
            >
              {activeStop.cover.media_type === "audio" ? (
                <AudioTile id={activeStop.cover.id} fileName={activeStop.cover.file_name} compact />
              ) : (
                <img
                  src={thumbUrl(activeStop.cover.id, "sm")}
                  alt={activeStop.cover.file_name}
                  className="size-full object-cover transition-opacity group-hover:opacity-90"
                />
              )}
              {activeStop.items.length > 1 && (
                <span className="tabular absolute bottom-0.5 right-0.5 rounded bg-black/72 px-1 py-px text-[9.5px] font-semibold leading-tight text-white">
                  {activeStop.items.length}
                </span>
              )}
            </button>
            <div className="min-w-0 flex-1 pr-4">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[12px] font-semibold text-fg">
                  {shortCityName(activeStop.locationName, lang) ??
                    formatLocation(activeStop.locationName, lang) ??
                    t("map.trailUnknownPlace")}
                </span>
                {activeStop.visitNumber > 1 && (
                  <span className="tabular shrink-0 rounded-full bg-accent-soft px-1.5 py-px text-[10px] font-semibold text-accent">
                    {t("map.trailVisitCount", { n: activeStop.visitNumber })}
                  </span>
                )}
              </div>
              <div className="tabular mt-0.5 truncate text-[10.5px] text-fg-2">
                {formatDateTime(activeStop.firstTakenAt, lang)}
              </div>
              {activeLegIncoming && (
                <div className="tabular mt-0.5 flex items-center gap-1.5 text-[10px] text-fg-3">
                  <span>+{formatDistanceKm(activeLegIncoming.distanceKm)}</span>
                  {activeLegIncoming.passIndex > 1 && (
                    <span className="font-medium text-accent">
                      ×{activeLegIncoming.passIndex}
                    </span>
                  )}
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label={t("common.close")}
              onClick={() => setArrivalCardDismissed(true)}
              className="absolute right-1.5 top-1.5 inline-flex size-5 items-center justify-center rounded text-fg-3 transition-colors hover:bg-hover hover:text-fg"
            >
              <X size={11} />
            </button>
          </div>
        </div>
      )}

      {/* Hover Tooltip on Repeated Route Corridors */}
      {trailOpen && hoveredCorridor && (
        <div
          className="map-surface pointer-events-none absolute z-[410] -translate-x-1/2 -translate-y-[calc(100%+12px)] rounded-lg px-2.5 py-1.5 text-[11.5px] shadow-pop"
          style={{ left: Math.round(hoveredCorridor.x), top: Math.round(hoveredCorridor.y) }}
        >
          <div className="flex items-center gap-1.5 font-medium text-fg">
            <span>
              {(() => {
                const a = shortCityName(hoveredCorridor.labelA, lang) ?? t("map.trailUnknownPlace");
                const b = shortCityName(hoveredCorridor.labelB, lang) ?? t("map.trailUnknownPlace");
                return a === b ? a : `${a} ↔ ${b}`;
              })()}
            </span>
          </div>
          <div className="tabular mt-0.5 flex items-center gap-2 text-[10.5px] text-fg-2">
            <span className="font-semibold text-accent">
              {t("map.trailRoutePasses", { n: hoveredCorridor.passes })}
            </span>
            <span>·</span>
            <span>{formatDistanceKm(hoveredCorridor.distanceKm)}</span>
          </div>
        </div>
      )}

      {/* Top-Left Floating Footprint Stats & City Quick-Jump Pills */}
      <div className="pointer-events-none absolute left-4 right-36 top-4 z-[420] flex flex-col items-start gap-2">
        <div className="map-surface pointer-events-auto flex min-h-9 flex-wrap items-center gap-2 rounded-xl px-3.5 py-1 shadow-pop">
          <MapPin size={15} className="text-accent" />
          <span className="tabular text-[12.5px] font-medium text-fg">
            {t("map.stats", { photos: points.length, spots: clusters.length })}
          </span>
          {points.length > 0 && (
            <>
              <div className="h-3.5 w-px bg-line-strong" />
              <Button size="sm" variant="ghost" onClick={fitAll}>
                <Crosshair size={13} /> {t("map.fitAll")}
              </Button>
              <div className="h-3.5 w-px bg-line-strong" />
              <Button
                size="sm"
                variant={trailOpen ? "primary" : "ghost"}
                onClick={() => (trailOpen ? exitTrailMode() : enterTrailMode())}
              >
                <Route size={13} /> {t("map.trail")}
              </Button>
            </>
          )}
        </div>
        {cityBuckets.length > 0 && !trailOpen && (
          <div className="no-scrollbar pointer-events-auto flex max-w-full items-center gap-1.5 overflow-x-auto pb-0.5">
            {cityBuckets.map((c) => {
              const active = activeCity === c.raw;
              return (
                <button
                  key={c.raw}
                  type="button"
                  onClick={() => (active ? fitAll() : focusCity(c))}
                  className={cx(
                    "flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium shadow-sm transition-colors",
                    active
                      ? "bg-accent-strong text-white"
                      : "map-surface text-fg hover:text-accent",
                  )}
                >
                  <span>{c.label}</span>
                  <span className={cx("tabular text-[10.5px]", active ? "text-white/80" : "text-fg-3")}>
                    {c.points.length}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Top-Right Floating Map Layer & Zoom Controls */}
      <div className="map-surface absolute right-4 top-4 z-[420] flex items-center gap-1 rounded-xl p-1 shadow-pop">
        <Menu
          align="end"
          trigger={
            <IconButton label={t("map.layer")}>
              <Layers size={15} />
            </IconButton>
          }
        >
          {(
            [
              ["auto", t("map.layerAuto")],
              ["light", t("map.layerLight")],
              ["dark", t("map.layerDark")],
              ["voyager", t("map.layerStandard")],
              ["satellite", t("map.layerSatellite")],
            ] as [TileStyle, string][]
          ).map(([val, label]) => (
            <MenuItem key={val} onSelect={() => updateTileStyle(val)}>
              <span className={cx("size-1.5 rounded-full", tileStyle === val ? "bg-accent" : "bg-transparent")} />
              {label}
            </MenuItem>
          ))}
          <MenuSeparator />
          {(
            [
              ["auto", t("map.sourceAuto")],
              ["amap", t("map.sourceAmap")],
              ["osm", t("map.sourceOsm")],
            ] as [MapSourcePref, string][]
          ).map(([val, label]) => (
            <MenuItem key={val} onSelect={() => updateSourcePref(val)}>
              <span className={cx("size-1.5 rounded-full", sourcePref === val ? "bg-accent" : "bg-transparent")} />
              {label}
            </MenuItem>
          ))}
        </Menu>
        <div className="h-4 w-px bg-line-strong" />
        <IconButton
          label={t("lightbox.zoomIn")}
          onClick={() => mapRef.current?.zoomIn()}
        >
          <span className="text-[15px] font-medium leading-none">+</span>
        </IconButton>
        <IconButton
          label={t("lightbox.zoomOut")}
          onClick={() => mapRef.current?.zoomOut()}
        >
          <span className="text-[15px] font-medium leading-none">−</span>
        </IconButton>
      </div>

      {/* Empty state overlay when no photos have GPS EXIF */}
      {points.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-[400] flex items-center justify-center p-6">
          <div className="map-surface pointer-events-auto max-w-md rounded-2xl p-8 text-center shadow-pop">
            <div className="mb-3 flex justify-center text-fg-3">
              <Compass size={32} strokeWidth={1.25} />
            </div>
            <h3 className="text-[15px] font-medium text-fg">{t("map.emptyTitle")}</h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg-2">
              {t("map.emptyHint")}
            </p>
          </div>
        </div>
      )}

      {/* Bottom Floating Stack: Trajectory Playback Bar + Collapsible Photo Strip */}
      {(trailOpen || stripItems.length > 0) && (
        <div className="pointer-events-none absolute bottom-4 left-4 right-4 z-[420] flex flex-col gap-2">
          {/* Chronological Trajectory Control Bar */}
          {trailOpen && trajectory.stops.length > 0 && (
            <div className="map-surface anim-pop pointer-events-auto rounded-xl px-3.5 py-2.5 shadow-pop">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {/* Transport & Speed Controls */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={
                      trailPlaying
                        ? t("map.trailPause")
                        : trailFinished
                          ? t("map.trailReplay")
                          : t("map.trailPlay")
                    }
                    onClick={toggleTrailPlay}
                    className="inline-flex size-8 items-center justify-center rounded-lg bg-accent-strong text-white shadow-sm transition-opacity hover:opacity-90"
                  >
                    {trailPlaying ? (
                      <Pause size={14} fill="currentColor" />
                    ) : trailFinished ? (
                      <RotateCcw size={14} />
                    ) : (
                      <Play size={14} fill="currentColor" className="translate-x-px" />
                    )}
                  </button>
                  <IconButton
                    label={t("map.trailPrev")}
                    disabled={activeStopIndex <= 0}
                    onClick={() => jumpToStop(activeStopIndex - 1)}
                  >
                    <SkipBack size={14} />
                  </IconButton>
                  <IconButton
                    label={t("map.trailNext")}
                    disabled={activeStopIndex >= trajectory.stops.length - 1}
                    onClick={() => jumpToStop(activeStopIndex + 1)}
                  >
                    <SkipForward size={14} />
                  </IconButton>
                  <Button size="sm" variant="ghost" onClick={showAllTrail}>
                    <FastForward size={13} /> {t("map.trailShowAll")}
                  </Button>
                  <button
                    type="button"
                    title={t("map.trailSpeed")}
                    onClick={() => setTrailSpeedIdx((i) => (i + 1) % TRAIL_SPEEDS.length)}
                    className="tabular ml-0.5 inline-flex h-7 min-w-[38px] items-center justify-center rounded-md bg-hover px-2 text-[11.5px] font-semibold text-fg transition-colors hover:bg-active"
                  >
                    {trailSpeed}×
                  </button>
                </div>

                {/* Live Chronological Readout */}
                <div className="flex min-w-0 flex-1 items-center justify-center gap-2 text-[12px]">
                  <Badge>
                    {t("map.trailStopProgress", {
                      cur: Math.min(activeStopIndex + 1, trajectory.stops.length),
                      total: trajectory.stops.length,
                    })}
                  </Badge>
                  {activeStop && (
                    <span className="truncate font-medium text-fg">
                      {shortCityName(activeStop.locationName, lang) ??
                        formatLocation(activeStop.locationName, lang) ??
                        t("map.trailUnknownPlace")}
                    </span>
                  )}
                  <span className="tabular hidden text-[11.5px] text-fg-3 md:inline">
                    {formatDistanceKm(trajectory.totalDistanceKm)}
                  </span>
                  {trajectory.maxCorridorPasses > 1 && (
                    <span className="tabular hidden rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold text-accent lg:inline">
                      {t("map.trailMaxOverlap", { n: trajectory.maxCorridorPasses })}
                    </span>
                  )}
                </div>

                {/* Overlap Stacking Style + Camera Follow + Pins + Exit */}
                <div className="flex items-center gap-1.5">
                  <div
                    role="radiogroup"
                    aria-label={t("map.trailOverlapHint")}
                    className="inline-flex rounded-lg bg-hover p-0.5"
                  >
                    {(
                      [
                        ["depth", t("map.trailOverlapDepth")],
                        ["width", t("map.trailOverlapWidth")],
                        ["both", t("map.trailOverlapBoth")],
                      ] as [TrajectoryOverlapMode, string][]
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={overlapMode === mode}
                        onClick={() => updateOverlapMode(mode)}
                        className={cx(
                          "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                          overlapMode === mode
                            ? "bg-active text-accent shadow-xs"
                            : "text-fg-2 hover:text-fg",
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="h-4 w-px bg-line-strong" />
                  <IconButton
                    label={t("map.trailFollow")}
                    active={followCamera}
                    onClick={() => setFollowCamera((v) => !v)}
                  >
                    <LocateFixed size={14} />
                  </IconButton>
                  <IconButton
                    label={t("map.trailPins")}
                    active={showTrailPins}
                    onClick={() => setShowTrailPins((v) => !v)}
                  >
                    <MapPin size={14} />
                  </IconButton>
                  <IconButton label={t("map.trailClose")} onClick={exitTrailMode}>
                    <X size={14} />
                  </IconButton>
                </div>
              </div>

              {/* Chronological Scrubbing Timeline */}
              <div className="mt-1.5 flex items-center gap-2.5">
                <span className="tabular shrink-0 text-[10.5px] text-fg-3">
                  {formatShortDate(trajectory.startTime, lang)}
                </span>
                <input
                  ref={sliderRef}
                  type="range"
                  min={0}
                  max={1000}
                  defaultValue={0}
                  aria-label={t("map.trail")}
                  onInput={(e) => {
                    const val = Number((e.currentTarget as HTMLInputElement).value);
                    scrubTrail(val / 1000);
                  }}
                  className="slider flex-1"
                />
                <span className="tabular shrink-0 text-[10.5px] text-fg-3">
                  {formatShortDate(trajectory.endTime, lang)}
                </span>
              </div>
            </div>
          )}

          {/* Collapsible Bottom Cluster / Viewport / Active-Stop Photo Strip */}
          {stripItems.length > 0 &&
            (stripCollapsed ? (
              <div className="map-surface anim-pop pointer-events-auto flex max-w-full items-center gap-2 self-start rounded-xl px-2.5 py-1.5 shadow-pop">
                <button
                  type="button"
                  onClick={toggleStripCollapsed}
                  className="flex min-w-0 items-center gap-2 text-left transition-opacity hover:opacity-85"
                >
                  <Images size={14} className="shrink-0 text-accent" />
                  <Badge>
                    {selectedCluster
                      ? t("map.clusterCount", { n: selectedCluster.items.length })
                      : trailOpen && activeStop
                        ? t("map.clusterCount", { n: activeStop.items.length })
                        : activeCity
                          ? t("map.clusterCount", { n: stripItems.length })
                          : t("map.inViewCount", { n: visiblePoints.length })}
                  </Badge>
                  {activePlaceLabel && (
                    <span className="max-w-[220px] truncate text-[12px] font-medium text-fg">
                      {activePlaceLabel}
                    </span>
                  )}
                </button>
                {(selectedCluster || activeCity) && (
                  <IconButton
                    label={t("common.close")}
                    onClick={() => {
                      setSelectedCluster(null);
                      setActiveCity(null);
                    }}
                  >
                    <X size={13} />
                  </IconButton>
                )}
                <IconButton label={t("map.expandStrip")} onClick={toggleStripCollapsed}>
                  <ChevronUp size={14} />
                </IconButton>
              </div>
            ) : (
              <div className="map-surface anim-pop pointer-events-auto rounded-xl p-3 shadow-pop">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge>
                      {selectedCluster
                        ? t("map.clusterCount", { n: selectedCluster.items.length })
                        : trailOpen && activeStop
                          ? t("map.clusterCount", { n: activeStop.items.length })
                          : activeCity
                            ? t("map.clusterCount", { n: stripItems.length })
                            : t("map.inViewCount", { n: visiblePoints.length })}
                    </Badge>
                    {activePlaceLabel && (
                      <span className="truncate text-[12px] font-medium text-fg">{activePlaceLabel}</span>
                    )}
                    {(selectedCluster || (trailOpen && activeStop)) && (
                      <span className="tabular hidden font-mono text-[11px] text-fg-3 sm:inline">
                        {(selectedCluster?.rawLat ?? activeStop!.rawLat).toFixed(5)},{" "}
                        {(selectedCluster?.rawLon ?? activeStop!.rawLon).toFixed(5)}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {(selectedCluster || activeCity) && (
                      <IconButton
                        label={t("common.close")}
                        onClick={() => {
                          setSelectedCluster(null);
                          setActiveCity(null);
                        }}
                      >
                        <X size={14} />
                      </IconButton>
                    )}
                    <IconButton label={t("map.collapseStrip")} onClick={toggleStripCollapsed}>
                      <ChevronDown size={14} />
                    </IconButton>
                  </div>
                </div>

                <div className="no-scrollbar flex gap-2 overflow-x-auto pb-0.5">
                  {stripItems.map((pt) => (
                    <button
                      key={pt.id}
                      type="button"
                      data-media-id={pt.id}
                      onClick={() => {
                        setInspectorOpen(useUi.getState().inspectorOpen, pt.id);
                        onOpenLightbox(pt.id, stripItems.map((x) => x.id));
                      }}
                      className="group relative h-[74px] w-[96px] shrink-0 overflow-hidden rounded-lg bg-surface"
                    >
                      {pt.media_type === "audio" ? (
                        <AudioTile id={pt.id} fileName={pt.file_name} compact />
                      ) : (
                        <img
                          src={thumbUrl(pt.id, "sm")}
                          alt={pt.file_name}
                          loading="lazy"
                          decoding="async"
                          className="size-full object-cover transition-opacity group-hover:opacity-90"
                        />
                      )}
                      {pt.media_type === "video" && (
                        <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-black/65 text-white">
                          <Play size={8} fill="currentColor" />
                        </span>
                      )}
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-1.5 pb-1 pt-3 text-left opacity-0 transition-opacity group-hover:opacity-100">
                        <div className="truncate text-[10px] font-medium text-white">
                          {formatDateTime(pt.taken_at, lang).split(" ")[0]}
                        </div>
                      </div>
                      <span className="absolute left-1 top-1 flex size-4 items-center justify-center rounded bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100">
                        <Maximize2 size={9} />
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
