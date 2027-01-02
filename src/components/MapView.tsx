import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  FastForward,
  FileUp,
  Film,
  FolderOpen,
  Gauge,
  Images,
  Layers,
  MapPin,
  Maximize2,
  Navigation,
  Pause,
  Play,
  RotateCcw,
  Route,
  SkipBack,
  SkipForward,
  Sparkles,
  X,
} from "lucide-react";
import { type CSSProperties, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { type GeoMediaPoint, type MapTileProvider, mapTileUrl, thumbUrl } from "../lib/api";
import { formatDateTime, formatLocation, shortCityName } from "../lib/format";
import { clusterGeoPoints, type GeoCluster } from "../lib/geoCluster";
import { isInGcj02Region, projectDisplayCoord } from "../lib/geoCoord";
import {
  buildGeoTrajectory,
  computeOverviewCamera,
  computeTrajectorySummary,
  distanceToQuadBezier,
  EXPORT_ASPECT_SPECS,
  type ExportAspectId,
  formatTrailSpeed,
  type GeoTrajectory,
  MAX_TRAIL_SPEED,
  MIN_TRAIL_SPEED,
  resolveExportDimensions,
  sampleCinematicCamera,
  sampleTrajectoryAt,
  sampleTrajectoryTimestamp,
  sliderFromSpeed,
  speedFromSlider,
  timeMsForStop,
  timestampToCalendarParts,
  type TrajectoryOverlapMode,
  type TrajectoryPlaybackSnapshot,
  type TrajectoryStop,
} from "../lib/geoTrajectory";
import {
  type DrawnCorridorHit,
  type DrawnStopHit,
  drawTrajectoryScene,
  formatDistanceKm,
  formatShortDate,
  parseCssColorRgb,
  type Rgb,
} from "../lib/geoTrajectoryRender";
import { useLang, useT } from "../lib/i18n";
import {
  filterGeoPointsByTime,
  formatMapTimeFilterLabel,
  isTimeFilterActive,
  type MapTimeFilter,
  summarizeGeoPointCalendar,
} from "../lib/mapTimeFilter";
import { isTauri, openExternal } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import { beginPointerFileDrag } from "../lib/useNativeDrag";
import { useUi } from "../lib/store";
import { MapTimeFilterControl } from "./MapTimeFilter";
import { MapTrailExportModal } from "./MapTrailExportModal";
import { GpxMatchModal } from "./GeoTimeDialogs";
import { SmartThumb } from "./MediaThumb";
import { RollingDateClock, TrailSummaryOverlay } from "./RollingDateClock";
import { toast } from "./Toast";
import { Badge, Button, ContextItem, ContextMenu, cx, IconButton, isPageShortcut, Menu, MenuItem, MenuSeparator } from "./ui";

type TileStyle = "auto" | "light" | "dark" | "voyager" | "satellite";
type MapSourcePref = "auto" | "amap" | "osm";

const MAP_STYLE_KEY = "shibapix.map.style";
const MAP_SOURCE_KEY = "shibapix.map.source";
const MAP_STRIP_COLLAPSED_KEY = "shibapix.map.stripCollapsed";
const MAP_TRAIL_OVERLAP_KEY = "shibapix.map.trailOverlap";
const MAP_TRAIL_SPEED_KEY = "shibapix.map.trailSpeed";
const MAP_PREVIEW_ASPECT_KEY = "shibapix.map.previewAspect";
const MAP_DYNAMIC_FOLLOW_KEY = "shibapix.map.dynamicFollow";

type PreviewAspect = "full" | ExportAspectId;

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

/**
 * TileLayer subclass with two clean anti-flash upgrades over stock Leaflet:
 * 1. `edgeBufferPx` expands `_getTiledPixelBounds` (WITHOUT modifying `_globalTileRange`!) so a
 *    1-tile (256px) overscan ring around all 4 viewport borders is preloaded cleanly.
 * 2. Deep parent/child tile retention (z-8 parents and z+6 children instead of Leaflet's +2 limit)
 *    keeps loaded tiles visible underneath until the target zoom level finishes loading.
 */
function createSmoothTileLayer(
  url: string,
  options: L.TileLayerOptions,
  edgeBufferPx = 256,
): L.TileLayer {
  const layer = L.tileLayer(url, options);
  const proto = layer as unknown as {
    _map?: L.Map;
    _tileZoom?: number;
    _tiles: Record<string, { coords: L.Coords; current?: boolean; active?: boolean; loaded?: number; retain?: boolean }>;
    _getTiledPixelBounds: (center: L.LatLng) => L.Bounds;
    _retainParent: (x: number, y: number, z: number, minZoom: number) => boolean;
    _retainChildren: (x: number, y: number, z: number, maxZoom: number) => boolean;
    _removeTile: (key: string) => void;
    _removeAllTiles: () => void;
    _pruneTiles: () => void;
    options: L.TileLayerOptions;
  };
  if (edgeBufferPx > 0) {
    const baseGetBounds = proto._getTiledPixelBounds;
    proto._getTiledPixelBounds = function (center: L.LatLng) {
      const b = baseGetBounds.call(this, center);
      if (b.min && b.max) {
        return L.bounds(
          L.point(b.min.x - edgeBufferPx, b.min.y - edgeBufferPx),
          L.point(b.max.x + edgeBufferPx, b.max.y + edgeBufferPx),
        );
      }
      return b;
    };
  }
  proto._pruneTiles = function () {
    if (!this._map) return;
    const z = this._map.getZoom();
    const minZ = this.options.minZoom ?? 0;
    const maxZ = this.options.maxZoom ?? 22;
    if (z > maxZ || z < minZ) {
      this._removeAllTiles();
      return;
    }
    for (const key in this._tiles) {
      const tile = this._tiles[key]!;
      tile.retain = Boolean(tile.current);
    }
    for (const key in this._tiles) {
      const tile = this._tiles[key]!;
      if (tile.current && !tile.active) {
        const c = tile.coords;
        if (!this._retainParent(c.x, c.y, c.z, Math.max(minZ, c.z - 8))) {
          this._retainChildren(c.x, c.y, c.z, Math.min(maxZ, c.z + 6));
        }
      }
    }
    for (const key in this._tiles) {
      if (!this._tiles[key]!.retain) {
        this._removeTile(key);
      }
    }
  };
  return layer;
}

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

interface MarkerEntry {
  marker: L.Marker;
  cluster: GeoCluster;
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
  onRefresh?: () => void;
}

export function MapView({
  points,
  focusCoord,
  onClearFocus,
  onOpenLightbox,
  onRefresh,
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
  const suppressMapStripClickRef = useRef(false);

  // Trajectory mode UI state
  const [trailOpen, setTrailOpen] = useState(false);
  const [trailPlaying, setTrailPlaying] = useState(false);
  const [trailSpeed, setTrailSpeed] = useState<number>(() => {
    const saved = Number(localStorage.getItem(MAP_TRAIL_SPEED_KEY));
    if (Number.isFinite(saved) && saved >= MIN_TRAIL_SPEED && saved <= MAX_TRAIL_SPEED) {
      return saved;
    }
    return 2;
  });
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [gpxModalOpen, setGpxModalOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [clockTs, setClockTs] = useState<number>(0);
  const [clockDistanceKm, setClockDistanceKm] = useState<number>(0);
  const [previewAspect, setPreviewAspect] = useState<PreviewAspect>(() => {
    const saved = localStorage.getItem(MAP_PREVIEW_ASPECT_KEY);
    if (saved && EXPORT_ASPECT_SPECS.some((s) => s.id === saved)) return saved as ExportAspectId;
    return "full";
  });
  const [timeFilter, setTimeFilter] = useState<MapTimeFilter>({ kind: "all" });
  const [cinematicCamera, setCinematicCamera] = useState<boolean>(
    () => localStorage.getItem(MAP_DYNAMIC_FOLLOW_KEY) === "1",
  );
  const [rootSize, setRootSize] = useState<{ w: number; h: number }>({ w: 1200, h: 780 });
  const lastClockDayKeyRef = useRef<number>(-1);
  const lastClockUpdatePerfRef = useRef<number>(0);
  const summaryTimerRef = useRef<number | null>(null);
  const finalePullRef = useRef<{ startPerfMs: number; durationMs: number } | null>(null);
  const summaryOpenRef = useRef(summaryOpen);
  summaryOpenRef.current = summaryOpen;
  const cinematicCameraRef = useRef(cinematicCamera);
  cinematicCameraRef.current = cinematicCamera;
  const stripCollapsedRef = useRef(stripCollapsed);
  stripCollapsedRef.current = stripCollapsed;
  const maxZoomRef = useRef(18);
  const [showTrailPins, setShowTrailPins] = useState(false);
  const [activeStopIndex, setActiveStopIndex] = useState(0);
  const [trailFinished, setTrailFinished] = useState(false);
  const [arrivalPulseKey, setArrivalPulseKey] = useState(0);
  const [arrivalCardDismissed, setArrivalCardDismissed] = useState(false);
  const [arrivalCardBelow, setArrivalCardBelow] = useState(false);
  const [hoveredCorridor, setHoveredCorridor] = useState<HoveredCorridorInfo | null>(null);

  const updateTrailSpeed = (next: number) => {
    const clamped = Math.max(MIN_TRAIL_SPEED, Math.min(MAX_TRAIL_SPEED, next));
    setTrailSpeed(clamped);
    localStorage.setItem(MAP_TRAIL_SPEED_KEY, String(clamped));
  };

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
  const updatePreviewAspect = (next: PreviewAspect) => {
    setPreviewAspect(next);
    localStorage.setItem(MAP_PREVIEW_ASPECT_KEY, next);
  };
  const updateCinematicCamera = (next: boolean) => {
    setCinematicCamera(next);
    localStorage.setItem(MAP_DYNAMIC_FOLLOW_KEY, next ? "1" : "0");
  };

  // Measure outer map workspace bounds so framed aspect-ratio previews (9:16, 3:4, 16:9, etc.) fit perfectly.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setRootSize({ w: Math.round(r.width), h: Math.round(r.height) });
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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
  maxZoomRef.current = tileCfg.maxZoom;
  const useGcj02 = tileCfg.useGcj02;
  const isDarkTile = resolvedTileKey === "dark" || resolvedTileKey === "satellite";

  // Compute exact centered pixel rectangle when previewing a specific video aspect ratio in Trajectory Mode.
  const framedStage = useMemo(() => {
    if (!trailOpen || previewAspect === "full") return null;
    const spec = EXPORT_ASPECT_SPECS.find((s) => s.id === previewAspect) ?? EXPORT_ASPECT_SPECS[0]!;
    const topPad = 60;
    const bottomPad = stripCollapsed ? 156 : 244;
    const sidePad = 28;
    const availW = Math.max(220, rootSize.w - sidePad * 2);
    const availH = Math.max(220, rootSize.h - topPad - bottomPad);
    const targetRatio = spec.wRatio / spec.hRatio;
    let w = availW;
    let h = w / targetRatio;
    if (h > availH) {
      h = availH;
      w = h * targetRatio;
    }
    w = Math.round(w);
    h = Math.round(h);
    const left = Math.round((rootSize.w - w) * 0.5);
    const top = Math.round(topPad + (availH - h) * 0.5);
    return {
      aspect: spec.id,
      w,
      h,
      left,
      top,
      compact: w < 460 || h < 480,
      dims: resolveExportDimensions(spec.id, "1080p"),
    };
  }, [trailOpen, previewAspect, rootSize.w, rootSize.h, stripCollapsed]);
  const isCompactStageRef = useRef(false);
  isCompactStageRef.current = Boolean(framedStage?.compact);
  const framedStageRef = useRef(framedStage);
  framedStageRef.current = framedStage;

  // Refresh parsed CSS --accent RGB whenever theme or accent changes.
  useEffect(() => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--accent");
    accentRgbRef.current = parseCssColorRgb(raw);
  }, [theme, accent]);

  // Calendar counts across all geotagged photos + active time-range filtered subset.
  const calendarSummary = useMemo(() => summarizeGeoPointCalendar(points), [points]);
  const filteredPoints = useMemo(
    () => filterGeoPointsByTime(points, timeFilter),
    [points, timeFilter],
  );
  const timeFilterActive = isTimeFilterActive(timeFilter);

  // Chronological trajectory with repeated-corridor aggregation (respecting active time filter).
  const trajectory = useMemo<GeoTrajectory>(
    () => buildGeoTrajectory(filteredPoints, { useGcj02 }),
    [filteredPoints, useGcj02],
  );
  const trajectorySummary = useMemo(
    () => computeTrajectorySummary(trajectory, lang),
    [trajectory, lang],
  );

  const clearSummaryTimer = useCallback(() => {
    if (summaryTimerRef.current !== null) {
      window.clearTimeout(summaryTimerRef.current);
      summaryTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearSummaryTimer(), [clearSummaryTimer]);

  const syncClockFromSnap = useCallback(
    (traj: GeoTrajectory, snap: TrajectoryPlaybackSnapshot, nowPerf: number, force = false) => {
      const ts = sampleTrajectoryTimestamp(traj, snap);
      const { dayKey } = timestampToCalendarParts(ts);
      const minIntervalMs = trailSpeedRef.current >= 16 ? 75 : 40;
      if (
        !force &&
        dayKey === lastClockDayKeyRef.current &&
        nowPerf - lastClockUpdatePerfRef.current < 180
      ) {
        return;
      }
      if (!force && nowPerf - lastClockUpdatePerfRef.current < minIntervalMs) {
        return;
      }
      lastClockDayKeyRef.current = dayKey;
      lastClockUpdatePerfRef.current = nowPerf;
      setClockTs(ts);
      let covered = 0;
      for (let i = 0; i < snap.completedLegs; i++) {
        covered += traj.legs[i]!.distanceKm;
      }
      if (snap.activeLegIndex !== null) {
        covered += traj.legs[snap.activeLegIndex]!.distanceKm * snap.activeLegProgress;
      }
      setClockDistanceKm(covered);
    },
    [],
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
  const activeStopIndexRef = useRef(activeStopIndex);
  activeStopIndexRef.current = activeStopIndex;
  const trailSpeedRef = useRef(trailSpeed);
  trailSpeedRef.current = trailSpeed;
  const exportModalOpenRef = useRef(exportModalOpen);
  exportModalOpenRef.current = exportModalOpen;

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
    for (const p of filteredPoints) {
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
  }, [filteredPoints, lang]);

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
    const clampedX = Math.max(
      isCompactStageRef.current ? 104 : 126,
      Math.min(size.x - (isCompactStageRef.current ? 104 : 126), pt.x),
    );
    const placeBelow = pt.y < (isCompactStageRef.current ? 132 : 165);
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

      const ripple = rippleRef.current;
      const res = drawTrajectoryScene(ctx, {
        trajectory: traj,
        snap,
        project: (lat, lon) => {
          const p = map.latLngToContainerPoint([lat, lon]);
          return { x: p.x, y: p.y };
        },
        mode: overlapModeRef.current,
        baseRgb: accentRgbRef.current,
        isDarkTile: isDarkTileRef.current,
        hoveredCorridorId: hoveredCorridorIdRef.current,
        hoveredStopIndex: hoveredStopIndexRef.current,
        ripple: ripple
          ? { stopIndex: ripple.stopIndex, elapsedMs: nowPerfMs - ripple.startPerfMs }
          : null,
      });

      drawnCorridorsRef.current = res.corridorHits;
      drawnStopsRef.current = res.stopHits;
      if (ripple && !res.rippleActive && nowPerfMs - ripple.startPerfMs >= 880) {
        rippleRef.current = null;
      }

      ctx.restore();
      return { needsContinue: res.rippleActive, snap };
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

  // Trigger a stop arrival ripple & card pop-in.
  const triggerArrivalAt = useCallback(
    (stopIndex: number) => {
      rippleRef.current = { stopIndex, startPerfMs: performance.now() };
      lastUiStopRef.current = stopIndex;
      activeStopIndexRef.current = stopIndex;
      setActiveStopIndex(stopIndex);
      setArrivalPulseKey((k) => k + 1);
      kickCanvasLoopRef.current();
      requestAnimationFrame(() => syncArrivalCardPosition());
    },
    [syncArrivalCardPosition],
  );

  /**
   * Position the Leaflet viewport dynamically:
   * - Default mode (`!cinematicCamera`): fits ALL places in the active trajectory completely inside
   *   the unobstructed viewport area (accounting for aspect frame, window size, and floating bars).
   * - Dynamic Follow mode (`cinematicCamera`): smoothly pans & zooms along stops and flight arcs.
   */
  const applyCinematicCameraAt = useCallback((timeMs: number, finaleProgress = 0) => {
    const map = mapRef.current;
    const traj = trajectoryRef.current;
    if (!map || traj.stops.length === 0) return;
    const size = map.getSize();
    if (size.x <= 0 || size.y <= 0) return;
    const cam = cinematicCameraRef.current
      ? sampleCinematicCamera(traj, timeMs, finaleProgress, size.x, size.y, maxZoomRef.current)
      : computeOverviewCamera(
          traj.stops,
          size.x,
          size.y,
          maxZoomRef.current,
          framedStageRef.current
            ? undefined
            : {
                top: 122,
                bottom: stripCollapsedRef.current ? 132 : 232,
                left: 64,
                right: 64,
              },
        );
    map.setView([cam.lat, cam.lon], cam.zoom, { animate: false });
  }, []);

  // Initialize Leaflet map once with smooth wheel zoom, canvas renderer & trajectory pane.
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [34.5, 108.9],
      zoom: 4,
      minZoom: 3,
      maxBounds: [
        [-85, -Infinity],
        [85, Infinity],
      ],
      maxBoundsViscosity: 0.85,
      zoomControl: false,
      attributionControl: true,
      worldCopyJump: true,
      preferCanvas: true,
      fadeAnimation: false,
      zoomAnimationThreshold: 8,
      wheelDebounceTime: 35,
      wheelPxPerZoomLevel: 65,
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

  // Re-invalidate Leaflet size & dynamically re-frame all stops whenever layout, aspect, strip,
  // trajectory (e.g. time range filter), or dynamic-follow mode changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !trailOpen || trajectory.stops.length === 0) return;
    const id = requestAnimationFrame(() => {
      if (!mapRef.current) return;
      mapRef.current.invalidateSize({ animate: false });
      applyCinematicCameraAt(playTimeRef.current, lastUiFinishedRef.current ? 1 : 0);
      drawTrajectory();
      syncArrivalCardPosition();
    });
    return () => cancelAnimationFrame(id);
  }, [
    trailOpen,
    previewAspect,
    cinematicCamera,
    stripCollapsed,
    rootSize.w,
    rootSize.h,
    framedStage?.w,
    framedStage?.h,
    trajectory,
    applyCinematicCameraAt,
    drawTrajectory,
    syncArrivalCardPosition,
  ]);

  // Main 60fps animation, cinematic gimbal camera & ripple driver loop when trajectory mode is open.
  useEffect(() => {
    if (!trailOpen) {
      finalePullRef.current = null;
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

      // Drive smooth 60fps cinematic gimbal camera during live playback and finale overview pull-back
      let finaleRunning = false;
      const fpState = finalePullRef.current;
      if (fpState && cinematicCameraRef.current) {
        const fp = Math.min(1, (now - fpState.startPerfMs) / Math.max(1, fpState.durationMs));
        applyCinematicCameraAt(traj.totalDurationMs, fp);
        if (fp < 1) {
          finaleRunning = true;
        } else {
          finalePullRef.current = null;
        }
      } else if (trailPlayingRef.current && cinematicCameraRef.current) {
        applyCinematicCameraAt(playTimeRef.current, 0);
      }

      const { needsContinue, snap } = drawTrajectory(now);
      syncSliderDom(snap.normalizedProgress);
      syncClockFromSnap(traj, snap, now, snap.finished);

      if (snap.currentStopIndex !== lastUiStopRef.current) {
        triggerArrivalAt(snap.currentStopIndex);
      } else {
        syncArrivalCardPosition();
      }

      if (snap.finished !== lastUiFinishedRef.current) {
        lastUiFinishedRef.current = snap.finished;
        setTrailFinished(snap.finished);
        if (snap.finished && trailPlayingRef.current) {
          trailPlayingRef.current = false;
          setTrailPlaying(false);
          clearSummaryTimer();
          if (cinematicCameraRef.current) {
            finalePullRef.current = { startPerfMs: now, durationMs: 920 };
            finaleRunning = true;
          }
          summaryTimerRef.current = window.setTimeout(
            () => {
              summaryTimerRef.current = null;
              if (trailOpenRef.current && lastUiFinishedRef.current && !exportModalOpenRef.current) {
                setSummaryOpen(true);
              }
            },
            cinematicCameraRef.current ? 1220 : 680,
          );
        }
      }

      if (trailPlayingRef.current || needsContinue || finaleRunning) {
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
    applyCinematicCameraAt,
    syncSliderDom,
    syncClockFromSnap,
    syncArrivalCardPosition,
    triggerArrivalAt,
    clearSummaryTimer,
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
      clearSummaryTimer();
      setSummaryOpen(false);
      const tMs = timeMsForStop(traj, hitStop);
      playTimeRef.current = tMs;
      trailPlayingRef.current = false;
      setTrailPlaying(false);
      setArrivalCardDismissed(false);
      lastUiFinishedRef.current = hitStop >= traj.stops.length - 1;
      setTrailFinished(lastUiFinishedRef.current);
      syncClockFromSnap(traj, sampleTrajectoryAt(traj, tMs), performance.now(), true);
      triggerArrivalAt(hitStop);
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
  }, [trailOpen, drawTrajectory, syncSliderDom, syncClockFromSnap, triggerArrivalAt, clearSummaryTimer]);

  // Swap tile layer cleanly when theme, style, or map provider changes:
  // Uses 4-shard parallel loading (`subdomains: 1..4` for AMap), 1-tile (256px) edge overscan
  // via `_getTiledPixelBounds`, immediate zoom-start fetching (`updateWhenZooming: true`), and
  // deep parent/child tile retention so zooming is smooth with zero patchwork blocks or black edges.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const prevBase = tileLayerRef.current;
    const prevOverlay = overlayLayerRef.current;
    const toneClass = !isTauri ? tileCfg.browserTone : undefined;
    const subdomains = tileCfg.useGcj02 ? ["1", "2", "3", "4"] : ["a", "b", "c"];

    const baseOpts: L.TileLayerOptions = {
      attribution: tileCfg.attribution,
      subdomains,
      minZoom: 2,
      maxZoom: tileCfg.maxZoom,
      maxNativeZoom: tileCfg.maxZoom,
      zIndex: 1,
      updateWhenZooming: true,
      updateWhenIdle: false,
      keepBuffer: 6,
      className: toneClass,
    };
    const layer = createSmoothTileLayer(mapTileUrl(tileCfg.provider), baseOpts, 256).addTo(map);
    tileLayerRef.current = layer;

    let overlay: L.TileLayer | null = null;
    if (tileCfg.overlayProvider) {
      overlay = createSmoothTileLayer(
        mapTileUrl(tileCfg.overlayProvider),
        {
          subdomains,
          minZoom: 2,
          maxZoom: tileCfg.maxZoom,
          maxNativeZoom: tileCfg.maxZoom,
          zIndex: 2,
          updateWhenZooming: true,
          updateWhenIdle: false,
          keepBuffer: 6,
          opacity: 0.9,
        },
        128,
      ).addTo(map);
      overlayLayerRef.current = overlay;
    } else {
      overlayLayerRef.current = null;
    }

    let cleaned = false;
    const cleanupPrev = () => {
      if (cleaned) return;
      cleaned = true;
      if (prevBase && prevBase !== layer && map.hasLayer(prevBase)) {
        map.removeLayer(prevBase);
      }
      if (prevOverlay && prevOverlay !== overlay && map.hasLayer(prevOverlay)) {
        map.removeLayer(prevOverlay);
      }
    };

    if (prevBase || prevOverlay) {
      layer.once("load", cleanupPrev);
      const timer = window.setTimeout(cleanupPrev, 1400);
      return () => {
        window.clearTimeout(timer);
        layer.off("load", cleanupPrev);
        cleanupPrev();
      };
    }
  }, [tileCfg]);

  // Auto-fit bounds once when geotagged points first arrive.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || filteredPoints.length === 0 || hasAutoFittedRef.current) return;
    hasAutoFittedRef.current = true;
    const latLngs = filteredPoints.map((p) => projectDisplayCoord(p.gps_lat, p.gps_lon, useGcj02));
    if (latLngs.length === 1) {
      map.setView(latLngs[0]!, 14);
    } else {
      map.fitBounds(L.latLngBounds(latLngs), { padding: [64, 64], maxZoom: 14 });
    }
  }, [filteredPoints, useGcj02]);

  // Whenever the user changes the map time range filter, reset stale selection and smoothly
  // re-frame the map to show all places visited during that range.
  const prevTimeFilterRef = useRef<MapTimeFilter>(timeFilter);
  useEffect(() => {
    if (prevTimeFilterRef.current === timeFilter) return;
    prevTimeFilterRef.current = timeFilter;
    setSelectedCluster(null);
    setActiveCity(null);
    if (trailOpenRef.current) {
      finalePullRef.current = null;
      clearSummaryTimer();
      setSummaryOpen(false);
      playTimeRef.current = 0;
      lastUiStopRef.current = 0;
      activeStopIndexRef.current = 0;
      lastUiFinishedRef.current = false;
      lastClockDayKeyRef.current = -1;
      setTrailFinished(false);
      setActiveStopIndex(0);
      if (trajectory.stops.length >= 2) {
        setClockTs(trajectory.startTime);
        setClockDistanceKm(0);
      }
      return;
    }
    const map = mapRef.current;
    if (!map || filteredPoints.length === 0) return;
    const latLngs = filteredPoints.map((p) => projectDisplayCoord(p.gps_lat, p.gps_lon, useGcj02));
    if (latLngs.length === 1) {
      map.flyTo(latLngs[0]!, 14, { duration: 0.45 });
    } else {
      map.fitBounds(L.latLngBounds(latLngs), {
        paddingTopLeft: [64, 104],
        paddingBottomRight: [64, stripCollapsedRef.current ? 92 : 184],
        maxZoom: 14,
      });
    }
  }, [timeFilter, filteredPoints, trajectory, useGcj02, clearSummaryTimer]);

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
    if (!bounds) return filteredPoints;
    const padded = bounds.pad(0.25);
    const s = padded.getSouth();
    const n = padded.getNorth();
    const w = padded.getWest();
    const e = padded.getEast();
    const out: GeoMediaPoint[] = [];
    for (let i = 0; i < filteredPoints.length; i++) {
      const p = filteredPoints[i]!;
      const [lat, lon] = projectDisplayCoord(p.gps_lat, p.gps_lon, useGcj02);
      if (lat >= s && lat <= n && lon >= w && lon <= e) {
        out.push(p);
      }
    }
    return out;
  }, [filteredPoints, bounds, useGcj02]);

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
      const pinFallbackSvg =
        cluster.cover.media_type === "video"
          ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M17 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/></svg>`
          : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>`;
      const inner =
        cluster.cover.media_type === "audio"
          ? `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:var(--accent-soft);color:var(--accent)"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/></svg></div>`
          : `<div style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:var(--panel);color:var(--fg-3)">${pinFallbackSvg}<img src="${thumbUrl(cluster.cover.id, "sm")}" alt="" loading="lazy" decoding="async" onerror="this.style.display='none'" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover" /></div>`;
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
    if (!map || filteredPoints.length === 0) return;
    if (trailOpen && trajectory.stops.length > 0) {
      const size = map.getSize();
      const cam = computeOverviewCamera(
        trajectory.stops,
        size.x,
        size.y,
        maxZoomRef.current,
        framedStageRef.current
          ? undefined
          : {
              top: 122,
              bottom: stripCollapsedRef.current ? 132 : 232,
              left: 64,
              right: 64,
            },
      );
      map.flyTo([cam.lat, cam.lon], cam.zoom, { duration: 0.45 });
    } else {
      const latLngs = filteredPoints.map((p) => projectDisplayCoord(p.gps_lat, p.gps_lon, useGcj02));
      if (latLngs.length === 1) {
        map.flyTo(latLngs[0]!, 14, { duration: 0.5 });
      } else {
        map.fitBounds(L.latLngBounds(latLngs), { padding: [64, 64], maxZoom: 14 });
      }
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
    finalePullRef.current = null;
    setSelectedCluster(null);
    setActiveCity(null);
    setArrivalCardDismissed(false);
    clearSummaryTimer();
    setSummaryOpen(false);
    playTimeRef.current = 0;
    lastUiStopRef.current = 0;
    activeStopIndexRef.current = 0;
    lastUiFinishedRef.current = false;
    lastClockDayKeyRef.current = -1;
    setClockTs(trajectory.startTime);
    setClockDistanceKm(0);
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
    finalePullRef.current = null;
    clearSummaryTimer();
    setSummaryOpen(false);
    trailOpenRef.current = false;
    trailPlayingRef.current = false;
    setTrailPlaying(false);
    setTrailOpen(false);
    setHoveredCorridor(null);
    rippleRef.current = null;
    requestAnimationFrame(() => mapRef.current?.invalidateSize({ animate: false }));
  }, [clearSummaryTimer]);

  const replayTrail = useCallback(() => {
    const traj = trajectoryRef.current;
    finalePullRef.current = null;
    clearSummaryTimer();
    setSummaryOpen(false);
    playTimeRef.current = 0;
    lastUiStopRef.current = 0;
    activeStopIndexRef.current = 0;
    lastUiFinishedRef.current = false;
    lastClockDayKeyRef.current = -1;
    setClockTs(traj.startTime);
    setClockDistanceKm(0);
    setTrailFinished(false);
    setActiveStopIndex(0);
    setArrivalCardDismissed(false);
    rippleRef.current = { stopIndex: 0, startPerfMs: performance.now() };
    setArrivalPulseKey((k) => k + 1);
    applyCinematicCameraAt(0, 0);
    trailPlayingRef.current = true;
    setTrailPlaying(true);
  }, [clearSummaryTimer, applyCinematicCameraAt]);

  const toggleTrailPlay = useCallback(() => {
    if (trailPlayingRef.current) {
      finalePullRef.current = null;
      clearSummaryTimer();
      trailPlayingRef.current = false;
      setTrailPlaying(false);
      return;
    }
    const traj = trajectoryRef.current;
    if (lastUiFinishedRef.current || playTimeRef.current >= traj.totalDurationMs) {
      replayTrail();
      return;
    }
    finalePullRef.current = null;
    clearSummaryTimer();
    setSummaryOpen(false);
    setArrivalCardDismissed(false);
    trailPlayingRef.current = true;
    setTrailPlaying(true);
  }, [clearSummaryTimer, replayTrail]);

  const jumpToStop = (idx: number) => {
    finalePullRef.current = null;
    clearSummaryTimer();
    setSummaryOpen(false);
    const clamped = Math.max(0, Math.min(trajectory.stops.length - 1, idx));
    const tMs = timeMsForStop(trajectory, clamped);
    playTimeRef.current = tMs;
    trailPlayingRef.current = false;
    setTrailPlaying(false);
    setArrivalCardDismissed(false);
    lastUiFinishedRef.current = clamped >= trajectory.stops.length - 1;
    setTrailFinished(lastUiFinishedRef.current);
    if (cinematicCameraRef.current) {
      applyCinematicCameraAt(tMs, 0);
    }
    const snap = sampleTrajectoryAt(trajectory, tMs);
    syncClockFromSnap(trajectory, snap, performance.now(), true);
    triggerArrivalAt(clamped);
    syncSliderDom(trajectory.totalDurationMs > 0 ? tMs / trajectory.totalDurationMs : 1);
    drawTrajectory();
  };

  const showAllTrail = () => {
    finalePullRef.current = null;
    clearSummaryTimer();
    setSummaryOpen(false);
    const lastIdx = Math.max(0, trajectory.stops.length - 1);
    playTimeRef.current = trajectory.totalDurationMs;
    trailPlayingRef.current = false;
    setTrailPlaying(false);
    lastUiFinishedRef.current = true;
    setTrailFinished(true);
    setArrivalCardDismissed(false);
    applyCinematicCameraAt(trajectory.totalDurationMs, 1);
    const snap = sampleTrajectoryAt(trajectory, trajectory.totalDurationMs);
    syncClockFromSnap(trajectory, snap, performance.now(), true);
    triggerArrivalAt(lastIdx);
    syncSliderDom(1);
    drawTrajectory();
  };

  const scrubTrail = (ratio: number) => {
    finalePullRef.current = null;
    clearSummaryTimer();
    setSummaryOpen(false);
    const clamped = Math.max(0, Math.min(1, ratio));
    playTimeRef.current = clamped * trajectory.totalDurationMs;
    trailPlayingRef.current = false;
    setTrailPlaying(false);
    setArrivalCardDismissed(false);
    if (cinematicCameraRef.current) {
      applyCinematicCameraAt(playTimeRef.current, clamped >= 0.999 ? 1 : 0);
    }
    const snap = sampleTrajectoryAt(trajectory, playTimeRef.current);
    lastUiFinishedRef.current = snap.finished;
    setTrailFinished(snap.finished);
    syncClockFromSnap(trajectory, snap, performance.now(), true);
    if (snap.currentStopIndex !== lastUiStopRef.current) {
      triggerArrivalAt(snap.currentStopIndex);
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
    if (activeCity) return filteredPoints.filter((p) => p.location_name === activeCity).slice(0, 80);
    return deferredVisiblePoints.slice(0, 60);
  }, [trailOpen, deferredActiveStop, selectedCluster, activeCity, filteredPoints, deferredVisiblePoints]);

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
      if (ui.lightboxMediaId || ui.slideshow || ui.studio || ui.editing || exportModalOpenRef.current || !isPageShortcut(e)) return;
      if (e.key === "Escape" && trailOpenRef.current) {
        e.preventDefault();
        if (summaryOpenRef.current) {
          setSummaryOpen(false);
        } else {
          exitTrailMode();
        }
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
          : (visiblePoints.length > 0 ? visiblePoints : filteredPoints).map((x) => x.id);
      onOpenLightbox(id, scope);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedCluster, stripItems, visiblePoints, filteredPoints, onOpenLightbox, setInspectorOpen, exitTrailMode, toggleTrailPlay]);

  const activeLegIncoming =
    activeStop && activeStop.index > 0 ? (trajectory.legs[activeStop.index - 1] ?? null) : null;

  return (
    <div ref={rootRef} className="relative isolate z-0 flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">
      {/* Cinema matte backdrop when previewing a specific video aspect ratio (9:16, 3:4, 16:9, etc.) */}
      {framedStage && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 bg-[#0b0d12]/95"
        />
      )}

      {/* Map + Trajectory Video Preview Stage (full-bleed in Full mode, or exact WYSIWYG aspect frame) */}
      <div
        className={cx(
          "overflow-hidden",
          framedStage
            ? "absolute z-10 rounded-2xl shadow-2xl ring-1 ring-white/15"
            : "relative flex min-h-0 flex-1",
        )}
        style={
          framedStage
            ? {
                left: framedStage.left,
                top: framedStage.top,
                width: framedStage.w,
                height: framedStage.h,
              }
            : undefined
        }
      >
      {/* Leaflet Canvas */}
      <div
        ref={mapContainerRef}
        style={
          {
            "--map-canvas-bg":
              resolvedTileKey === "satellite"
                ? "#0f1722"
                : resolvedTileKey === "dark"
                  ? "#141921"
                  : "#eaeef2",
          } as CSSProperties
        }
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

      {/* Fixed-Position Editorial Rolling Year + Date Clock (inside the exact preview frame!) */}
      {trailOpen && trajectory.stops.length > 0 && (
        <div
          className={cx(
            "pointer-events-none absolute z-[415]",
            framedStage ? "left-3 top-3" : "left-4 top-[62px]",
          )}
        >
          <RollingDateClock
            timestampSec={clockTs || trajectory.startTime}
            speed={trailSpeed}
            placeLabel={
              activeStop
                ? shortCityName(activeStop.locationName, lang) ??
                  formatLocation(activeStop.locationName, lang) ??
                  t("map.trailUnknownPlace")
                : null
            }
            distanceKm={clockDistanceKm}
            hidden={summaryOpen}
            compact={Boolean(framedStage?.compact)}
          />
        </div>
      )}

      {/* Subtle Aspect Ratio & Resolution Watermark Pill inside Framed Stage */}
      {framedStage && !summaryOpen && (
        <div className="pointer-events-none absolute right-3 top-3 z-[415] flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[10.5px] font-medium text-white/85 backdrop-blur-sm">
          <span className="tabular font-semibold">{framedStage.aspect}</span>
          <span className="text-white/45">·</span>
          <span className="tabular text-white/70">
            {framedStage.dims.width}×{framedStage.dims.height}
          </span>
          {cinematicCamera && (
            <>
              <span className="text-white/45">·</span>
              <span className="text-accent">{t("map.cinematicShort")}</span>
            </>
          )}
        </div>
      )}

      {/* Animated Arrival Photo Card anchored over the active stop */}
      {trailOpen && activeStop && !arrivalCardDismissed && (
        <div
          ref={arrivalCardWrapRef}
          className="pointer-events-none absolute left-0 top-0 z-[405]"
          style={{ visibility: "hidden" }}
        >
          <ContextMenu
            items={
              <>
                <ContextItem
                  onSelect={() => {
                    setInspectorOpen(useUi.getState().inspectorOpen, activeStop.cover.id);
                    onOpenLightbox(
                      activeStop.cover.id,
                      activeStop.items.map((x) => x.id),
                    );
                  }}
                >
                  <Maximize2 size={14} /> {t("lightbox.fit")}
                </ContextItem>
                <ContextItem onSelect={() => void revealMediaWithFeedback(activeStop.cover.id, t)}>
                  <FolderOpen size={14} /> {t("batch.reveal")}
                </ContextItem>
              </>
            }
          >
          <div
            key={`${activeStop.index}-${arrivalPulseKey}`}
            className={cx(
              "map-surface pointer-events-auto relative flex items-center gap-2 rounded-xl p-2 shadow-pop",
              framedStage?.compact ? "w-[216px]" : "w-[238px] gap-2.5",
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
              className={cx(
                "group relative shrink-0 overflow-hidden rounded-lg bg-surface",
                framedStage?.compact ? "size-10" : "size-12",
              )}
            >
              <SmartThumb
                id={activeStop.cover.id}
                mediaType={activeStop.cover.media_type}
                fileName={activeStop.cover.file_name}
                size="sm"
                micro
                imgClassName="transition-opacity group-hover:opacity-90"
              />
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
                    {framedStage?.compact
                      ? `#${activeStop.visitNumber}`
                      : t("map.trailVisitCount", { n: activeStop.visitNumber })}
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
          </ContextMenu>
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

      {/* Ending Footprint Summary Overlay rendered right inside the exact preview frame! */}
      {trailOpen && trajectory.stops.length > 0 && (
        <TrailSummaryOverlay
          open={summaryOpen}
          summary={trajectorySummary}
          compact={Boolean(framedStage?.compact)}
          onClose={() => setSummaryOpen(false)}
          onReplay={replayTrail}
          onExportVideo={() => {
            clearSummaryTimer();
            setSummaryOpen(false);
            trailPlayingRef.current = false;
            setTrailPlaying(false);
            setExportModalOpen(true);
          }}
        />
      )}
      </div>

      {/* Top-Left Floating Footprint Stats, Director Aspect-Ratio Preview Switcher & City Quick-Jump Pills */}
      <div className="pointer-events-none absolute left-4 right-36 top-4 z-[420] flex flex-col items-start gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="map-surface pointer-events-auto flex min-h-9 flex-wrap items-center gap-2 rounded-xl px-3.5 py-1 shadow-pop">
            <MapPin size={15} className="text-accent" />
            <span className="tabular text-[12.5px] font-medium text-fg">
              {t("map.stats", { photos: filteredPoints.length, spots: clusters.length })}
            </span>
            {points.length > 0 && (
              <>
                <div className="h-3.5 w-px bg-line-strong" />
                <MapTimeFilterControl
                  value={timeFilter}
                  onChange={setTimeFilter}
                  calendar={calendarSummary}
                />
              </>
            )}
            {filteredPoints.length > 0 && (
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
            <div className="h-3.5 w-px bg-line-strong" />
            <Button size="sm" variant="ghost" onClick={() => setGpxModalOpen(true)}>
              <FileUp size={13} /> {t("gpx.importBtn")}
            </Button>
          </div>

          {/* Live Director Preview Framing (Aspect Ratio Switcher + Cinematic Camera Toggle) */}
          {trailOpen && trajectory.stops.length > 0 && (
            <div className="map-surface anim-pop pointer-events-auto flex min-h-9 items-center gap-1.5 rounded-xl px-2 py-1 shadow-pop">
              <div
                role="radiogroup"
                aria-label={t("map.previewFrameLabel")}
                className="inline-flex items-center gap-0.5 rounded-lg bg-hover p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={previewAspect === "full"}
                  onClick={() => updatePreviewAspect("full")}
                  className={cx(
                    "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                    previewAspect === "full"
                      ? "bg-active text-accent shadow-xs"
                      : "text-fg-2 hover:text-fg",
                  )}
                >
                  {t("map.previewFull")}
                </button>
                {EXPORT_ASPECT_SPECS.map((spec) => (
                  <button
                    key={spec.id}
                    type="button"
                    role="radio"
                    aria-checked={previewAspect === spec.id}
                    onClick={() => updatePreviewAspect(spec.id)}
                    className={cx(
                      "tabular rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors",
                      previewAspect === spec.id
                        ? "bg-active text-accent shadow-xs"
                        : "text-fg-2 hover:text-fg",
                    )}
                  >
                    {spec.id}
                  </button>
                ))}
              </div>
              <div className="h-4 w-px bg-line-strong" />
              <button
                type="button"
                aria-pressed={cinematicCamera}
                title={t("map.cinematicToggle")}
                onClick={() => updateCinematicCamera(!cinematicCamera)}
                className={cx(
                  "inline-flex h-6 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium transition-colors",
                  cinematicCamera
                    ? "bg-accent-strong text-white shadow-xs"
                    : "bg-hover text-fg-2 hover:text-fg",
                )}
              >
                <Navigation size={12} />
                <span>{t("map.cinematicShort")}</span>
              </button>
            </div>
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

      {/* Empty state overlay when no photos have GPS EXIF, or none match the selected time range */}
      {points.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 z-[400] flex items-center justify-center p-6">
          <div className="map-surface pointer-events-auto max-w-md rounded-2xl p-8 text-center shadow-pop">
            <div className="mb-3 flex justify-center text-fg-3">
              <Compass size={32} strokeWidth={1.25} />
            </div>
            <h3 className="text-[15px] font-medium text-fg">{t("map.emptyTitle")}</h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg-2">
              {t("map.emptyHint")}
            </p>
            <div className="mt-4 flex justify-center">
              <Button size="sm" variant="primary" onClick={() => setGpxModalOpen(true)}>
                <FileUp size={13} /> {t("gpx.importBtn")}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        filteredPoints.length === 0 &&
        timeFilterActive && (
          <div className="pointer-events-none absolute inset-0 z-[400] flex items-center justify-center p-6">
            <div className="map-surface pointer-events-auto max-w-sm rounded-2xl p-6 text-center shadow-pop">
              <div className="mb-2.5 flex justify-center text-fg-3">
                <Compass size={28} strokeWidth={1.25} />
              </div>
              <h3 className="text-[14.5px] font-medium text-fg">{t("map.timeEmptyTitle")}</h3>
              <p className="mt-1.5 text-[12px] leading-relaxed text-fg-2">
                {t("map.timeEmptyHint", {
                  range: formatMapTimeFilterLabel(timeFilter, lang, {
                    all: t("map.timeAll"),
                    thisYear: t("map.timeThisYear"),
                    thisMonth: t("map.timeThisMonth"),
                    last30d: t("map.timeLast30d"),
                    last1y: t("map.timeLast1y"),
                    custom: t("map.timeCustom"),
                  }),
                })}
              </p>
              <div className="mt-4 flex justify-center">
                <Button size="sm" variant="primary" onClick={() => setTimeFilter({ kind: "all" })}>
                  {t("map.timeShowAll")}
                </Button>
              </div>
            </div>
          </div>
        )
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
                  <div className="mx-0.5 h-4 w-px bg-line-strong" />
                  {/* Continuous Logarithmic Speed Slider (0.5x – 64x) */}
                  {(() => {
                    const sliderPos = sliderFromSpeed(trailSpeed) * 100;
                    const estSec = Math.max(0.1, trajectory.totalDurationMs / (trailSpeed * 1000));
                    const estLabel = estSec < 10 ? estSec.toFixed(1) : String(Math.round(estSec));
                    return (
                      <div
                        className="flex items-center gap-1.5 rounded-lg bg-hover/70 px-2 py-0.5"
                        title={t("map.trailSpeedSlider", { sec: estLabel })}
                      >
                        <Gauge size={13} className="shrink-0 text-fg-3" />
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={0.5}
                          value={sliderPos}
                          aria-label={t("map.trailSpeed")}
                          onChange={(e) => {
                            const next = speedFromSlider(Number(e.target.value) / 100);
                            updateTrailSpeed(next);
                          }}
                          style={{ "--fill": `${sliderPos.toFixed(1)}%` } as CSSProperties}
                          className="slider w-[82px] sm:w-[96px]"
                        />
                        <button
                          type="button"
                          onDoubleClick={() => updateTrailSpeed(1)}
                          onClick={() => updateTrailSpeed(trailSpeed >= 32 ? 1 : trailSpeed < 4 ? 4 : trailSpeed < 16 ? 16 : 64)}
                          className="tabular min-w-[34px] text-right text-[11.5px] font-semibold text-fg transition-colors hover:text-accent"
                        >
                          {formatTrailSpeed(trailSpeed)}
                        </button>
                      </div>
                    );
                  })()}
                </div>

                {/* Live Chronological Readout (single-line; city & mileage also shown in RollingDateClock) */}
                <div className="flex min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap text-[12px]">
                  <Badge className="shrink-0 whitespace-nowrap">
                    {t("map.trailStopProgress", {
                      cur: Math.min(activeStopIndex + 1, trajectory.stops.length),
                      total: trajectory.stops.length,
                    })}
                  </Badge>
                  {activeStop && (
                    <span className="hidden max-w-[120px] truncate font-medium text-fg 2xl:inline">
                      {shortCityName(activeStop.locationName, lang) ??
                        formatLocation(activeStop.locationName, lang) ??
                        t("map.trailUnknownPlace")}
                    </span>
                  )}
                  <span className="tabular hidden shrink-0 whitespace-nowrap text-[11.5px] text-fg-3 xl:inline">
                    {formatDistanceKm(trajectory.totalDistanceKm)}
                  </span>
                  {trajectory.maxCorridorPasses > 1 && (
                    <span className="tabular hidden shrink-0 whitespace-nowrap rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold text-accent xl:inline">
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
                    label={t("map.trailPins")}
                    active={showTrailPins}
                    onClick={() => setShowTrailPins((v) => !v)}
                  >
                    <MapPin size={14} />
                  </IconButton>
                  <div className="h-4 w-px bg-line-strong" />
                  <IconButton
                    label={t("map.summaryButton")}
                    active={summaryOpen}
                    onClick={() => {
                      clearSummaryTimer();
                      setSummaryOpen((v) => !v);
                    }}
                  >
                    <Sparkles size={14} />
                  </IconButton>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      clearSummaryTimer();
                      setSummaryOpen(false);
                      trailPlayingRef.current = false;
                      setTrailPlaying(false);
                      setExportModalOpen(true);
                    }}
                  >
                    <Film size={13} /> {t("map.exportVideo")}
                  </Button>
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
                    <ContextMenu
                      key={pt.id}
                      items={
                        <>
                          <ContextItem
                            onSelect={() => {
                              setInspectorOpen(useUi.getState().inspectorOpen, pt.id);
                              onOpenLightbox(pt.id, stripItems.map((x) => x.id));
                            }}
                          >
                            <Maximize2 size={14} /> {t("lightbox.fit")}
                          </ContextItem>
                          <ContextItem onSelect={() => void revealMediaWithFeedback(pt.id, t)}>
                            <FolderOpen size={14} /> {t("batch.reveal")}
                          </ContextItem>
                        </>
                      }
                    >
                    <button
                      type="button"
                      data-media-id={pt.id}
                      draggable={false}
                      onPointerDown={(e) =>
                        beginPointerFileDrag(e, () => [pt.id], {
                          t,
                          suppressClickRef: suppressMapStripClickRef,
                        })
                      }
                      onClick={() => {
                        if (suppressMapStripClickRef.current) {
                          suppressMapStripClickRef.current = false;
                          return;
                        }
                        setInspectorOpen(useUi.getState().inspectorOpen, pt.id);
                        onOpenLightbox(pt.id, stripItems.map((x) => x.id));
                      }}
                      className="group relative h-[74px] w-[96px] shrink-0 overflow-hidden rounded-lg bg-surface"
                    >
                      <SmartThumb
                        id={pt.id}
                        mediaType={pt.media_type}
                        fileName={pt.file_name}
                        size="sm"
                        dense
                        loading="lazy"
                        imgClassName="transition-opacity group-hover:opacity-90"
                      />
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
                    </ContextMenu>
                  ))}
                </div>
              </div>
            ))}
        </div>
      )}

      {/* Custom-Duration Trajectory Video Export Dialog (inherits active preview aspect & cinematic camera!) */}
      <MapTrailExportModal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        trajectory={trajectory}
        initialOverlapMode={overlapMode}
        initialAspect={previewAspect === "full" ? "16:9" : previewAspect}
        initialCinematic={cinematicCamera}
        provider={tileCfg.provider}
        overlayProvider={tileCfg.overlayProvider}
        maxZoom={tileCfg.maxZoom}
        browserTone={tileCfg.browserTone}
        attributionText={tileCfg.attribution}
        isDarkTile={isDarkTile}
        baseRgb={accentRgbRef.current}
        getCurrentView={() => {
          const map = mapRef.current;
          if (!map) return undefined;
          const center = map.getCenter();
          const size = map.getSize();
          return {
            centerLat: center.lat,
            centerLon: center.lng,
            zoom: map.getZoom(),
            viewWidth: size.x,
            viewHeight: size.y,
          };
        }}
      />
      {gpxModalOpen && (
        <GpxMatchModal
          onClose={() => setGpxModalOpen(false)}
          onDone={() => onRefresh?.()}
        />
      )}
    </div>
  );
}
