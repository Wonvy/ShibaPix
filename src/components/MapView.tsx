import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  Compass,
  Crosshair,
  Layers,
  MapPin,
  Maximize2,
  Play,
  X,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { type GeoMediaPoint, type MapTileProvider, mapTileUrl, thumbUrl } from "../lib/api";
import { formatDateTime, formatLocation, shortCityName } from "../lib/format";
import { clusterGeoPoints, type GeoCluster } from "../lib/geoCluster";
import { isInGcj02Region, projectDisplayCoord } from "../lib/geoCoord";
import { useLang, useT } from "../lib/i18n";
import { isTauri, openExternal } from "../lib/platform";
import { useUi } from "../lib/store";
import { AudioTile } from "./AudioCard";
import { Badge, Button, cx, IconButton, isPageShortcut, Menu, MenuItem, MenuSeparator } from "./ui";

type TileStyle = "auto" | "light" | "dark" | "voyager" | "satellite";
type MapSourcePref = "auto" | "amap" | "osm";

const MAP_STYLE_KEY = "shibapix.map.style";
const MAP_SOURCE_KEY = "shibapix.map.source";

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

interface MarkerEntry {
  marker: L.Marker;
  cluster: GeoCluster;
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
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);

  const rootRef = useRef<HTMLDivElement>(null);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const overlayLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const markersByIdRef = useRef<Map<string, MarkerEntry>>(new Map());
  const activeMarkerIdRef = useRef<string | null>(null);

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
  const [zoom, setZoom] = useState(4);
  const [bounds, setBounds] = useState<L.LatLngBounds | null>(null);
  const [selectedCluster, setSelectedCluster] = useState<GeoCluster | null>(null);
  const [activeCity, setActiveCity] = useState<string | null>(null);
  const hasAutoFittedRef = useRef(false);

  const updateTileStyle = (next: TileStyle) => {
    setTileStyle(next);
    localStorage.setItem(MAP_STYLE_KEY, next);
  };
  const updateSourcePref = (next: MapSourcePref) => {
    setSourcePref(next);
    localStorage.setItem(MAP_SOURCE_KEY, next);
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

  // Initialize Leaflet map once with smooth wheel zoom & canvas rendering.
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
    map.on("moveend zoomend", syncViewport);
    syncViewport();

    const ro = new ResizeObserver(() => map.invalidateSize({ animate: false }));
    ro.observe(el);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      markersByIdRef.current.clear();
      activeMarkerIdRef.current = null;
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      overlayLayerRef.current = null;
      markersLayerRef.current = null;
    };
  }, []);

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

  // Defer strip updates slightly so zooming/panning never waits on rendering 60 strip thumbnails.
  const deferredVisiblePoints = useDeferredValue(visiblePoints);
  const stripItems = useMemo(() => {
    if (selectedCluster) return selectedCluster.items.slice(0, 120);
    if (activeCity) return points.filter((p) => p.location_name === activeCity).slice(0, 80);
    return deferredVisiblePoints.slice(0, 60);
  }, [selectedCluster, activeCity, points, deferredVisiblePoints]);

  const activePlaceLabel = selectedCluster
    ? formatLocation(selectedCluster.cover.location_name, lang)
    : activeCity
      ? formatLocation(activeCity, lang)
      : null;

  // Spacebar quick preview on hovered strip photo, hovered map pin, selected cluster, or first visible item.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      if (ui.lightboxMediaId || ui.slideshow || ui.studio || ui.editing || !isPageShortcut(e)) return;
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
  }, [selectedCluster, stripItems, visiblePoints, points, onOpenLightbox, setInspectorOpen]);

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

      {/* Top-Left Floating Footprint Stats & City Quick-Jump Pills */}
      <div className="pointer-events-none absolute left-4 right-36 top-4 z-[400] flex flex-col items-start gap-2">
        <div className="map-surface pointer-events-auto flex min-h-9 items-center gap-2.5 rounded-xl px-3.5 py-1 shadow-pop">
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
            </>
          )}
        </div>
        {cityBuckets.length > 0 && (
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
      <div className="map-surface absolute right-4 top-4 z-[400] flex items-center gap-1 rounded-xl p-1 shadow-pop">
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

      {/* Bottom Floating Cluster / Viewport Photo Strip */}
      {stripItems.length > 0 && (
        <div className="map-surface anim-pop absolute bottom-4 left-4 right-4 z-[400] rounded-xl p-3 shadow-pop">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge>
                {selectedCluster
                  ? t("map.clusterCount", { n: selectedCluster.items.length })
                  : activeCity
                    ? t("map.clusterCount", { n: stripItems.length })
                    : t("map.inViewCount", { n: visiblePoints.length })}
              </Badge>
              {activePlaceLabel && (
                <span className="truncate text-[12px] font-medium text-fg">{activePlaceLabel}</span>
              )}
              {selectedCluster && (
                <span className="tabular hidden font-mono text-[11px] text-fg-3 sm:inline">
                  {selectedCluster.rawLat.toFixed(5)}, {selectedCluster.rawLon.toFixed(5)}
                </span>
              )}
            </div>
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
      )}
    </div>
  );
}
