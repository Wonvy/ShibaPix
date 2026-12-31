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
import { useEffect, useMemo, useRef, useState } from "react";
import { type GeoMediaPoint, mapTileUrl, thumbUrl } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { clusterGeoPoints, type GeoCluster } from "../lib/geoCluster";
import { useLang, useT } from "../lib/i18n";
import { openExternal } from "../lib/platform";
import { useUi } from "../lib/store";
import { Badge, Button, cx, IconButton, Menu, MenuItem } from "./ui";

type TileStyle = "auto" | "light" | "dark" | "voyager" | "satellite";

const OSM = {
  url: mapTileUrl(),
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  maxZoom: 19,
};

/** `tone` recolours the one street map there is; see `styles.css`. */
const TILE_LAYERS: Record<
  Exclude<TileStyle, "auto">,
  { url: string; attribution: string; maxZoom: number; tone?: string }
> = {
  dark: { ...OSM, tone: "map-dark" },
  light: { ...OSM, tone: "map-light" },
  voyager: OSM,
  satellite: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri",
    maxZoom: 18,
  },
};

interface MapViewProps {
  points: GeoMediaPoint[];
  focusCoord: { lat: number; lon: number; mediaId?: string } | null;
  onClearFocus: () => void;
  onOpenLightbox: (mediaId: string) => void;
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

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);

  const [tileStyle, setTileStyle] = useState<TileStyle>("auto");
  const [zoom, setZoom] = useState(4);
  const [bounds, setBounds] = useState<L.LatLngBounds | null>(null);
  const [selectedCluster, setSelectedCluster] = useState<GeoCluster | null>(null);
  const hasAutoFittedRef = useRef(false);

  const resolvedTileKey = useMemo<Exclude<TileStyle, "auto">>(() => {
    if (tileStyle !== "auto") return tileStyle;
    if (theme === "paper") return "voyager";
    if (theme === "light") return "light";
    if (theme === "system") {
      return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    }
    return "dark";
  }, [tileStyle, theme]);

  // Initialize Leaflet map once
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [34.5, 108.9],
      zoom: 4,
      zoomControl: false,
      attributionControl: true,
      worldCopyJump: true,
    });

    const markers = L.layerGroup().addTo(map);
    mapRef.current = map;
    markersLayerRef.current = markers;

    const syncViewport = () => {
      setZoom(map.getZoom());
      setBounds(map.getBounds());
    };
    map.on("moveend zoomend", syncViewport);
    syncViewport();

    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(el);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      markersLayerRef.current = null;
    };
  }, []);

  // Swap tile layer smoothly when theme or style changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }
    const cfg = TILE_LAYERS[resolvedTileKey];
    const layer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      className: cfg.tone,
    }).addTo(map);
    tileLayerRef.current = layer;
  }, [resolvedTileKey]);

  // Auto-fit bounds once when geotagged points first arrive
  useEffect(() => {
    const map = mapRef.current;
    if (!map || points.length === 0 || hasAutoFittedRef.current) return;
    hasAutoFittedRef.current = true;
    const latLngs = points.map((p) => [p.gps_lat, p.gps_lon] as [number, number]);
    if (latLngs.length === 1) {
      map.setView(latLngs[0]!, 13);
    } else {
      map.fitBounds(L.latLngBounds(latLngs), { padding: [64, 64], maxZoom: 14 });
    }
  }, [points]);

  // Fly to a specific photo coordinate when navigated from Inspector
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusCoord) return;
    hasAutoFittedRef.current = true;
    map.flyTo([focusCoord.lat, focusCoord.lon], 15, { duration: 0.7 });
    onClearFocus();
  }, [focusCoord, onClearFocus]);

  // Filter points roughly within visible bounds (with buffer) before clustering
  const visiblePoints = useMemo(() => {
    if (!bounds) return points;
    const padded = bounds.pad(0.25);
    return points.filter((p) => padded.contains([p.gps_lat, p.gps_lon]));
  }, [points, bounds]);

  const clusters = useMemo(
    () => clusterGeoPoints(visiblePoints, zoom, 62),
    [visiblePoints, zoom],
  );

  // Render crisp photo-pin DOM markers onto Leaflet layer
  useEffect(() => {
    const layer = markersLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;
    layer.clearLayers();

    for (const cluster of clusters) {
      const count = cluster.items.length;
      const src = thumbUrl(cluster.cover.id, "sm");
      const active = selectedCluster?.id === cluster.id;
      const html = `
        <div class="shiba-map-pin ${active ? "is-active" : ""}">
          <div class="shiba-map-pin-frame">
            <img src="${src}" alt="" loading="lazy" decoding="async" />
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

      const marker = L.marker([cluster.lat, cluster.lon], { icon });
      marker.on("click", () => {
        if (count === 1) {
          setSelectedCluster(cluster);
          setInspectorOpen(useUi.getState().inspectorOpen, cluster.cover.id);
        } else if (map.getZoom() < 14 && (cluster.bounds.maxLat - cluster.bounds.minLat > 0.002 || cluster.bounds.maxLon - cluster.bounds.minLon > 0.002)) {
          map.fitBounds(
            [
              [cluster.bounds.minLat, cluster.bounds.minLon],
              [cluster.bounds.maxLat, cluster.bounds.maxLon],
            ],
            { padding: [80, 80], maxZoom: 16 },
          );
          setSelectedCluster(cluster);
        } else {
          setSelectedCluster(cluster);
        }
      });
      marker.addTo(layer);
    }
  }, [clusters, selectedCluster, setInspectorOpen]);

  const fitAll = () => {
    const map = mapRef.current;
    if (!map || points.length === 0) return;
    const latLngs = points.map((p) => [p.gps_lat, p.gps_lon] as [number, number]);
    if (latLngs.length === 1) {
      map.flyTo(latLngs[0]!, 13, { duration: 0.6 });
    } else {
      map.fitBounds(L.latLngBounds(latLngs), { padding: [64, 64], maxZoom: 14 });
    }
    setSelectedCluster(null);
  };

  const stripItems = selectedCluster ? selectedCluster.items : visiblePoints.slice(0, 60);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">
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
        className={cx(
          "size-full flex-1",
          theme === "paper" && resolvedTileKey === "voyager" && "sepia-[0.18] contrast-[0.98]",
        )}
      />

      {/* Top-Left Floating Footprint Stats Pill */}
      <div className="glass-bar absolute left-4 top-4 z-[400] flex items-center gap-2.5 min-h-9 rounded-xl px-3.5 py-1 shadow-pop">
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

      {/* Top-Right Floating Map Layer & Zoom Controls */}
      <div className="glass-bar absolute right-4 top-4 z-[400] flex items-center gap-1 rounded-xl p-1 shadow-pop">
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
            <MenuItem key={val} onSelect={() => setTileStyle(val)}>
              <span className={cx("size-1.5 rounded-full", tileStyle === val ? "bg-accent" : "bg-transparent")} />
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
          <div className="glass-bar pointer-events-auto max-w-md rounded-2xl p-8 text-center shadow-pop">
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
        <div className="glass-bar anim-pop absolute bottom-4 left-4 right-4 z-[400] rounded-xl p-3 shadow-pop">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge>
                {selectedCluster
                  ? t("map.clusterCount", { n: selectedCluster.items.length })
                  : t("map.inViewCount", { n: visiblePoints.length })}
              </Badge>
              {selectedCluster && (
                <span className="tabular font-mono text-[11.5px] text-fg-3">
                  {selectedCluster.lat.toFixed(4)}, {selectedCluster.lon.toFixed(4)}
                </span>
              )}
            </div>
            {selectedCluster && (
              <IconButton label={t("common.close")} onClick={() => setSelectedCluster(null)}>
                <X size={14} />
              </IconButton>
            )}
          </div>

          <div className="no-scrollbar flex gap-2 overflow-x-auto pb-0.5">
            {stripItems.map((pt) => (
              <button
                key={pt.id}
                type="button"
                onClick={() => {
                  setInspectorOpen(useUi.getState().inspectorOpen, pt.id);
                  onOpenLightbox(pt.id);
                }}
                className="group relative h-[74px] w-[96px] shrink-0 overflow-hidden rounded-lg bg-surface"
              >
                <img
                  src={thumbUrl(pt.id, "sm")}
                  alt={pt.file_name}
                  loading="lazy"
                  decoding="async"
                  className="size-full object-cover transition-opacity group-hover:opacity-90"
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
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
