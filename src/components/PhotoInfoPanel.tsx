import {
  Check,
  Clock,
  Compass,
  Copy,
  FolderOpen,
  Heart,
  MapPin,
  Mountain,
  Pencil,
  Search,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  type Album,
  api,
  type FaceDetection,
  faceUrl,
  type GridItem,
  type MediaItem,
  mediaUrl,
  petUrl,
  type PhotoInfo,
  type Sighting,
} from "../lib/api";
import { loadPicture } from "../lib/compose";
import { formatDateTime, formatLocation } from "../lib/format";
import { computeHistogram, type Histogram, histogramHeights } from "../lib/histogram";
import { type MessageKey, useLang, useT } from "../lib/i18n";
import { formatDuration, formatSize } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import { useUi } from "../lib/store";
import { PhotoColorCard } from "./ColorSwatches";
import { PhotoExposureVisual } from "./PhotoExposureVisual";
import { PhotoWeatherCard } from "./PhotoWeatherCard";
import { toast } from "./Toast";
import { cx } from "./ui";

/** Shown on the photo at all times, so its colours are fixed rather than themed. */
const CHANNELS = { r: "#e5484d", g: "#46c47c", b: "#4c8dff", luma: "#d5d7dc" } as const;
type Channel = keyof typeof CHANNELS;

export const formatShutter = (s: number) => (s >= 0.4 ? `${+s.toFixed(1)}s` : `1/${Math.round(1 / s)}`);
const signed = (n: number, digits: number) => `${n > 0 ? "+" : ""}${+n.toFixed(digits)}`;
const percent = (n: number) => `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`;

export function formatAltitude(
  meters: number,
  t: (k: MessageKey, vars?: Record<string, string | number>) => string,
): string {
  const abs = Math.abs(meters);
  const formatted = abs.toLocaleString(undefined, {
    minimumFractionDigits: abs % 1 === 0 ? 0 : 1,
    maximumFractionDigits: 1,
  });
  if (meters < 0) {
    return `${t("info.belowSeaLevel", { m: formatted })} (-${formatted} m)`;
  }
  return `${formatted} m`;
}

export function formatCompassHeading(
  deg: number,
  refCode: string | null | undefined,
  t: (k: MessageKey) => string,
): string {
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
  const norm = ((deg % 360) + 360) % 360;
  const cardinal = t(`info.dir.${dirs[Math.round(norm / 45) % 8]}` as MessageKey);
  const refLabel =
    refCode === "T" ? ` (${t("info.trueNorth")})` : refCode === "M" ? ` (${t("info.magneticNorth")})` : "";
  return `${+norm.toFixed(1)}° ${cardinal}${refLabel}`;
}

export function formatGpsHuman(lat: number, lon: number): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(5)}°${ns}, ${Math.abs(lon).toFixed(5)}°${ew}`;
}

export function formatAspectRatio(w: number, h: number): string | null {
  if (w <= 0 || h <= 0) return null;
  const r = w / h;
  const common: [number, number][] = [
    [1, 1],
    [3, 2],
    [2, 3],
    [4, 3],
    [3, 4],
    [16, 9],
    [9, 16],
    [5, 4],
    [4, 5],
    [16, 10],
    [10, 16],
    [21, 9],
    [65, 24],
  ];
  for (const [a, b] of common) {
    if (Math.abs(r - a / b) / (a / b) < 0.015) {
      return `${a}:${b}`;
    }
  }
  const gcd = (x: number, y: number): number => (y === 0 ? x : gcd(y, x % y));
  const g = gcd(w, h);
  const rw = Math.round(w / g);
  const rh = Math.round(h / g);
  if (rw <= 32 && rh <= 32) return `${rw}:${rh}`;
  return `${r.toFixed(2)}:1`;
}

export function formatColorSpaceLabel(
  info: PhotoInfo | null | undefined,
  t: (k: MessageKey) => string,
): string | null {
  if (!info) return null;
  if (info.color_profile) return info.color_profile;
  if (info.color_space === 1) return "sRGB";
  if (info.color_space === 2) return "Adobe RGB";
  if (info.color_space === 65535) return t("info.uncalibrated");
  if (typeof info.color_space === "number") return String(info.color_space);
  return null;
}

/** Measure the picture itself; nearest-neighbour sampling keeps clipped pixels clipped. */
async function measure(id: string): Promise<Histogram> {
  const img = await loadPicture(mediaUrl(id));
  const scale = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return computeHistogram(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
}

function HistogramPlot({ data, channels, height }: { data: Histogram; channels: Channel[]; height: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const paths = useMemo(() => {
    const heights = histogramHeights(channels.map((c) => data[c]));
    return heights.map((h) => `M0 100 ${h.map((v, i) => `L${i} ${(100 - v * 100).toFixed(2)}`).join("")} L255 100Z`);
  }, [data, channels]);

  return (
    <div
      className="relative"
      onPointerMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        setHover(Math.max(0, Math.min(255, Math.round(((e.clientX - box.left) / box.width) * 255))));
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg
        viewBox="0 0 255 100"
        preserveAspectRatio="none"
        className="block w-full overflow-hidden rounded-md bg-white/[0.05]"
        style={{ height }}
        aria-hidden
      >
        {[64, 128, 191].map((x) => (
          <line key={x} x1={x} x2={x} y1="0" y2="100" stroke="rgb(255 255 255 / 0.08)" vectorEffect="non-scaling-stroke" />
        ))}
        {channels.map((c, i) => (
          <path
            key={c}
            d={paths[i]}
            fill={CHANNELS[c]}
            fillOpacity={channels.length > 1 ? 0.5 : 0.75}
            stroke={CHANNELS[c]}
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
            style={{ mixBlendMode: "screen" }}
          />
        ))}
        {hover !== null && (
          <line x1={hover} x2={hover} y1="0" y2="100" stroke="white" strokeOpacity="0.7" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      {hover !== null && (
        <div
          className="tabular pointer-events-none absolute top-1 whitespace-nowrap rounded bg-black/80 px-1.5 py-0.5 text-[10.5px] text-white"
          style={hover < 128 ? { left: `calc(${(hover / 255) * 100}% + 6px)` } : { right: `calc(${100 - (hover / 255) * 100}% + 6px)` }}
        >
          {hover}
          {channels.map((c) => (
            <span key={c} className="ml-1.5 text-white/70">
              {c === "luma" ? "Y" : c.toUpperCase()} {((data[c][hover]! / data.pixels) * 100).toFixed(2)}%
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-white/45">
      {children}
    </div>
  );
}

function Row({
  label,
  value,
  highlight = false,
  action,
}: {
  label: string;
  value: React.ReactNode;
  highlight?: boolean;
  action?: React.ReactNode;
}) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="flex items-baseline justify-between gap-3 py-[3px] text-[12px]">
      <span className="shrink-0 text-white/50">{label}</span>
      <span
        className={cx(
          "tabular flex min-w-0 items-center justify-end gap-1.5 break-words text-right",
          highlight ? "font-medium text-white" : "text-white/90",
        )}
      >
        <span className="min-w-0 break-all">{value}</span>
        {action}
      </span>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string | null; sub?: string | null }) {
  return (
    <div className="rounded-lg bg-white/[0.04] px-2.5 py-2">
      <div className="tabular truncate text-[14px] font-medium text-white">{value ?? "–"}</div>
      <div className="mt-0.5 flex items-center justify-between gap-1 text-[10.5px] text-white/50">
        <span className="truncate">{label}</span>
        {sub && <span className="tabular shrink-0 text-white/65">{sub}</span>}
      </div>
    </div>
  );
}

const RGB: Channel[] = ["r", "g", "b"];
const SINGLE: Record<Channel, Channel[]> = { r: ["r"], g: ["g"], b: ["b"], luma: ["luma"] };

export interface CachedPhotoMeta {
  detail?: MediaItem | null;
  albums?: Album[];
  faces?: FaceDetection[];
  tags?: string[];
  pets?: Sighting[];
  info?: PhotoInfo | null;
  histogram?: Histogram | "error" | null;
}

const photoMetaCache = new Map<string, CachedPhotoMeta>();

export function getCachedPhotoMeta(mediaId: string): CachedPhotoMeta | undefined {
  const hit = photoMetaCache.get(mediaId);
  if (hit) {
    photoMetaCache.delete(mediaId);
    photoMetaCache.set(mediaId, hit);
  }
  return hit;
}

export function patchPhotoMetaCache(mediaId: string, patch: Partial<CachedPhotoMeta>): void {
  const prev = photoMetaCache.get(mediaId) ?? {};
  const next = { ...prev, ...patch };
  photoMetaCache.delete(mediaId);
  photoMetaCache.set(mediaId, next);
  if (photoMetaCache.size > 48) {
    const oldest = photoMetaCache.keys().next().value;
    if (oldest) photoMetaCache.delete(oldest);
  }
}

export function prefetchPhotoMeta(mediaId: string, mediaType: GridItem["media_type"]): void {
  const existing = photoMetaCache.get(mediaId);
  if (existing?.detail && existing?.info) return;
  void api
    .getMediaDetail(mediaId)
    .then((d) =>
      patchPhotoMetaCache(mediaId, {
        detail: d.item,
        albums: d.albums ?? [],
        faces: d.faces ?? [],
        tags: d.tags ?? [],
      }),
    )
    .catch(() => {});
  void api
    .photoInfo(mediaId)
    .then((i) => patchPhotoMetaCache(mediaId, { info: i }))
    .catch(() => {});
  if (mediaType !== "audio") {
    void api
      .petsInPhoto(mediaId)
      .then((list) => patchPhotoMetaCache(mediaId, { pets: list }))
      .catch(() => {});
  }
}

export function toDatetimeLocalValue(tsSecs: number): string {
  const d = new Date(tsSecs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function parseDatetimeLocalValue(val: string): number | null {
  if (!val.trim()) return null;
  const ms = new Date(val).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function splitStemExt(fileName: string): { stem: string; ext: string } {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return { stem: fileName, ext: "" };
  return { stem: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

export function parseCoordsInput(raw: string): { lat: number; lon: number } | null {
  const parts = raw
    .trim()
    .split(/[\s,，;/]+/)
    .filter(Boolean);
  if (parts.length !== 2) return null;
  const lat = Number(parts[0]);
  const lon = Number(parts[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

export interface PhotoInfoPanelProps {
  item: GridItem;
  onToggleFavorite?: (ids: string[], fav: boolean) => void;
  onRate?: (ids: string[], rating: number) => void;
  onViewOnMap?: (lat: number, lon: number, mediaId: string) => void;
  onEditTime?: (mediaId: string, currentTs: number) => void;
  onEditLocation?: (
    mediaId: string,
    lat: number | null,
    lon: number | null,
    place: string | null,
  ) => void;
  onChanged?: () => void;
}

export function PhotoInfoPanel({
  item,
  onToggleFavorite,
  onRate,
  onViewOnMap,
  onEditTime,
  onEditLocation,
  onChanged,
}: PhotoInfoPanelProps) {
  const t = useT();
  const lang = useLang();
  const advanced = useUi((s) => s.infoAdvanced);
  const setAdvanced = useUi((s) => s.setInfoAdvanced);
  const visualMode = useUi((s) => s.infoVisual);
  const setVisualMode = useUi((s) => s.setInfoVisual);
  const initialCached = getCachedPhotoMeta(item.id);
  const [detail, setDetail] = useState<MediaItem | null>(initialCached?.detail ?? null);
  const [albums, setAlbums] = useState<Album[]>(initialCached?.albums ?? []);
  const [faces, setFaces] = useState<FaceDetection[]>(initialCached?.faces ?? []);
  const [tags, setTags] = useState<string[]>(initialCached?.tags ?? []);
  const [newTag, setNewTag] = useState("");
  const [pets, setPets] = useState<Sighting[]>(initialCached?.pets ?? []);
  const [info, setInfo] = useState<PhotoInfo | null>(initialCached?.info ?? null);
  const [histogram, setHistogram] = useState<Histogram | "error" | null>(initialCached?.histogram ?? null);
  const [tagFilter, setTagFilter] = useState("");
  const [tagGroup, setTagGroup] = useState<"all" | "exif" | "gps" | "image">("all");
  const [copiedKey, setCopiedKey] = useState<"coords" | "path" | null>(null);

  // Direct inline field editors (no modal popup or full-panel flicker)
  const [editingField, setEditingField] = useState<"name" | "time" | "place" | "coords" | null>(null);
  const [draftValue, setDraftValue] = useState("");
  const [savingField, setSavingField] = useState(false);

  // Local optimistic overrides so edited values appear immediately without waiting for grid refresh
  const [localFavorite, setLocalFavorite] = useState(item.is_favorite);
  const [localRating, setLocalRating] = useState(item.rating);

  useEffect(() => {
    setLocalFavorite(item.is_favorite);
    setLocalRating(item.rating);
  }, [item.id, item.is_favorite, item.rating]);

  useEffect(() => {
    setEditingField(null);
    setDraftValue("");
    setNewTag("");
  }, [item.id]);

  const addInlineTag = async () => {
    const clean = newTag.trim().replace(/^#+/, "");
    if (!clean || tags.includes(clean)) {
      setNewTag("");
      return;
    }
    const nextTags = [...tags, clean];
    setNewTag("");
    setTags(nextTags);
    patchPhotoMetaCache(item.id, { tags: nextTags });
    try {
      await api.updateTags([item.id], [clean], []);
      onChanged?.();
    } catch (err) {
      const rollback = tags.filter((x) => x !== clean);
      setTags(rollback);
      patchPhotoMetaCache(item.id, { tags: rollback });
      toast(String(err), "error");
    }
  };

  const removeInlineTag = async (tag: string) => {
    const nextTags = tags.filter((x) => x !== tag);
    setTags(nextTags);
    patchPhotoMetaCache(item.id, { tags: nextTags });
    try {
      await api.updateTags([item.id], [], [tag]);
      onChanged?.();
    } catch (err) {
      const rollback = nextTags.includes(tag) ? nextTags : [...nextTags, tag];
      setTags(rollback);
      patchPhotoMetaCache(item.id, { tags: rollback });
      toast(String(err), "error");
    }
  };

  const isImage = item.media_type === "image";

  // Stale-while-revalidate: hydrate synchronously from cache if available,
  // and NEVER wipe existing fields to null/empty when switching photos.
  useEffect(() => {
    let alive = true;
    const cached = getCachedPhotoMeta(item.id);
    if (cached) {
      if (cached.detail !== undefined) setDetail(cached.detail);
      if (cached.albums !== undefined) setAlbums(cached.albums);
      if (cached.faces !== undefined) setFaces(cached.faces);
      if (cached.tags !== undefined) setTags(cached.tags);
      if (cached.pets !== undefined) setPets(cached.pets);
      if (cached.info !== undefined) setInfo(cached.info);
      if (cached.histogram !== undefined) setHistogram(cached.histogram);
    }

    // Fast SQLite metadata queries fire immediately so fields update in place within a few ms.
    void api
      .getMediaDetail(item.id)
      .then((d) => {
        if (!alive) return;
        const nextAlbums = d.albums ?? [];
        const nextFaces = d.faces ?? [];
        const nextTags = d.tags ?? [];
        setDetail(d.item);
        setAlbums(nextAlbums);
        setFaces(nextFaces);
        setTags(nextTags);
        patchPhotoMetaCache(item.id, {
          detail: d.item,
          albums: nextAlbums,
          faces: nextFaces,
          tags: nextTags,
        });
      })
      .catch(() => {});

    void api
      .photoInfo(item.id)
      .then((i) => {
        if (!alive) return;
        setInfo(i);
        patchPhotoMetaCache(item.id, { info: i });
      })
      .catch(() => {});

    if (item.media_type !== "audio") {
      void api
        .petsInPhoto(item.id)
        .then((list) => {
          if (!alive) return;
          setPets(list);
          patchPhotoMetaCache(item.id, { pets: list });
        })
        .catch(() => {});
    } else {
      setPets([]);
    }

    // Debounce only the CPU canvas histogram measurement when not already cached.
    let histTimer: ReturnType<typeof setTimeout> | null = null;
    if (isImage && !cached?.histogram) {
      histTimer = setTimeout(() => {
        measure(item.id)
          .then((h) => {
            if (!alive) return;
            setHistogram(h);
            patchPhotoMetaCache(item.id, { histogram: h });
          })
          .catch(() => {
            if (!alive) return;
            setHistogram("error");
          });
      }, 65);
    }

    return () => {
      alive = false;
      if (histTimer) clearTimeout(histTimer);
    };
  }, [item.id, item.media_type, isImage]);

  const currentDetail = detail?.id === item.id ? detail : null;
  const displayFileName = currentDetail?.file_name ?? item.file_name;
  const displayTakenAt = currentDetail?.taken_at ?? item.taken_at;

  const commitInlineEdit = async () => {
    if (!editingField || savingField) return;
    const field = editingField;
    setSavingField(true);
    try {
      if (field === "name") {
        const { stem: curStem, ext } = splitStemExt(displayFileName);
        let nextStem = draftValue.trim();
        if (ext && nextStem.toLowerCase().endsWith(ext.toLowerCase())) {
          nextStem = nextStem.slice(0, -ext.length).trim();
        }
        if (!nextStem || nextStem === curStem) {
          setEditingField(null);
          return;
        }
        const res = await api.batchRename([item.id], nextStem);
        if (res.failed.length > 0) {
          toast(res.failed[0]!, "error");
          return;
        }
        const newFileName = ext ? `${nextStem}${ext}` : nextStem;
        setDetail((prev) => {
          const next = prev ? { ...prev, file_name: newFileName } : prev;
          if (next) patchPhotoMetaCache(item.id, { detail: next });
          return next;
        });
        setEditingField(null);
        toast(t("info.saved"));
        onChanged?.();
      } else if (field === "time") {
        const nextTs = parseDatetimeLocalValue(draftValue);
        if (!nextTs) {
          setEditingField(null);
          return;
        }
        await api.adjustMediaTime({
          ids: [item.id],
          mode: "set",
          base_ts: nextTs,
          update_mtime: true,
        });
        setDetail((prev) => {
          const next = prev ? { ...prev, taken_at: nextTs } : prev;
          if (next) patchPhotoMetaCache(item.id, { detail: next });
          return next;
        });
        setEditingField(null);
        toast(t("info.saved"));
        onChanged?.();
      } else if (field === "place") {
        const nextPlace = draftValue.trim() || null;
        await api.setMediaLocation([item.id], nextPlace);
        setDetail((prev) => {
          const next = prev ? { ...prev, location_name: nextPlace } : prev;
          if (next) patchPhotoMetaCache(item.id, { detail: next });
          return next;
        });
        setEditingField(null);
        toast(t("info.saved"));
        onChanged?.();
      } else if (field === "coords") {
        const trimmed = draftValue.trim();
        if (!trimmed) {
          await api.setMediaGps([item.id], null, null, null);
          setDetail((prev) => {
            const next = prev ? { ...prev, gps_lat: null, gps_lon: null, location_name: null } : prev;
            if (next) patchPhotoMetaCache(item.id, { detail: next });
            return next;
          });
          setInfo((prev) => {
            const next = prev ? { ...prev, gps_lat: null, gps_lon: null } : prev;
            if (next) patchPhotoMetaCache(item.id, { info: next });
            return next;
          });
          setEditingField(null);
          toast(t("info.saved"));
          onChanged?.();
          return;
        }
        const parsed = parseCoordsInput(trimmed);
        if (!parsed) {
          toast(t("info.invalidCoords"), "error");
          return;
        }
        const res = await api.setMediaGps([item.id], parsed.lat, parsed.lon);
        const resolvedPlace = res.location_name ?? currentDetail?.location_name ?? null;
        setDetail((prev) => {
          const next = prev
            ? { ...prev, gps_lat: parsed.lat, gps_lon: parsed.lon, location_name: resolvedPlace }
            : prev;
          if (next) patchPhotoMetaCache(item.id, { detail: next });
          return next;
        });
        setInfo((prev) => {
          const next = prev ? { ...prev, gps_lat: parsed.lat, gps_lon: parsed.lon } : prev;
          if (next) patchPhotoMetaCache(item.id, { info: next });
          return next;
        });
        setEditingField(null);
        toast(t("info.saved"));
        onChanged?.();
      }
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setSavingField(false);
    }
  };

  const handleToggleInlineFavorite = async () => {
    const next = !localFavorite;
    setLocalFavorite(next);
    setDetail((prev) => {
      const updated = prev ? { ...prev, is_favorite: next } : prev;
      if (updated) patchPhotoMetaCache(item.id, { detail: updated });
      return updated;
    });
    if (onToggleFavorite) {
      onToggleFavorite([item.id], next);
    } else {
      try {
        await api.setFavorite([item.id], next);
        onChanged?.();
      } catch (err) {
        setLocalFavorite(!next);
        toast(String(err), "error");
      }
    }
  };

  const handleInlineRate = async (stars: number) => {
    const next = localRating === stars ? 0 : stars;
    setLocalRating(next);
    setDetail((prev) => {
      const updated = prev ? { ...prev, rating: next } : prev;
      if (updated) patchPhotoMetaCache(item.id, { detail: updated });
      return updated;
    });
    if (onRate) {
      onRate([item.id], next);
    } else {
      try {
        await api.setRating([item.id], next);
        onChanged?.();
      } catch (err) {
        setLocalRating(localRating);
        toast(String(err), "error");
      }
    }
  };

  const copyText = (text: string, key: "coords" | "path", msgKey: MessageKey) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    toast(t(msgKey));
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
  };

  const named = (group: string, value: number | null | undefined) => {
    if (value === null || value === undefined) return null;
    const key = `info.${group}.${value}`;
    const text = t(key as MessageKey);
    return text === key ? String(value) : text;
  };

  const width = detail?.width || item.width;
  const height = detail?.height || item.height;
  const megapixels = (width * height) / 1e6;
  const aspectRatio = formatAspectRatio(width, height);
  const focal =
    info?.focal_length != null
      ? `${+info.focal_length.toFixed(1)}mm`
      : detail?.focal_length ?? null;
  const focal35Sub = info?.focal_length_35mm ? `${info.focal_length_35mm}mm` : null;
  const shutterDisplay =
    info?.exposure_time != null
      ? formatShutter(info.exposure_time)
      : detail?.shutter_speed ?? null;
  const apertureDisplay =
    info?.f_number != null
      ? `f/${+info.f_number.toFixed(1)}`
      : detail?.aperture ?? null;
  const isoDisplay =
    info?.iso != null ? String(info.iso) : detail?.iso != null ? String(detail.iso) : null;
  const measured = histogram && histogram !== "error" ? histogram : null;

  const camDisplay = useMemo(() => {
    const make = detail?.camera_make ?? info?.camera_make ?? null;
    const model = detail?.camera_model ?? info?.camera_model ?? null;
    return cameraName({ camera_make: make, camera_model: model });
  }, [detail?.camera_make, detail?.camera_model, info?.camera_make, info?.camera_model]);

  const lensDisplay = useMemo(() => {
    const lm = detail?.lens_model ?? info?.lens_model ?? null;
    const lmake = info?.lens_make ?? null;
    if (!lm) return info?.lens_spec ?? null;
    if (lmake && !lm.toLowerCase().startsWith(lmake.split(" ")[0]!.toLowerCase())) {
      return `${lmake} ${lm}`.trim();
    }
    return lm;
  }, [detail?.lens_model, info?.lens_model, info?.lens_make, info?.lens_spec]);

  const gpsLat = detail?.gps_lat ?? info?.gps_lat ?? null;
  const gpsLon = detail?.gps_lon ?? info?.gps_lon ?? null;
  const placeName = formatLocation(detail?.location_name, lang);
  const hasLocationSection =
    Boolean(placeName) ||
    (gpsLat !== null && gpsLon !== null) ||
    info?.gps_altitude != null ||
    info?.relative_altitude != null ||
    info?.gps_direction != null ||
    info?.gps_speed_kmh != null ||
    info?.gps_h_error != null ||
    info?.temperature_c != null ||
    info?.pressure_hpa != null ||
    info?.humidity_pct != null ||
    info?.water_depth_m != null;

  const colorSpaceLabel = formatColorSpaceLabel(info, t);

  const filteredTags = useMemo(() => {
    if (!info?.tags?.length) return [];
    const q = tagFilter.trim().toLowerCase();
    return info.tags.filter((tag) => {
      if (tagGroup !== "all") {
        if (tagGroup === "image" && tag.group !== "image" && tag.group !== "video") return false;
        if (tagGroup !== "image" && tag.group !== tagGroup) return false;
      }
      if (!q) return true;
      return tag.name.toLowerCase().includes(q) || tag.value.toLowerCase().includes(q);
    });
  }, [info?.tags, tagFilter, tagGroup]);

  return (
    <aside
      className="anim-fade flex w-[330px] shrink-0 flex-col border-l border-white/[0.08] bg-[#141518] text-white"
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/[0.06] px-4">
        <span className="text-[13px] font-medium">{t("info.title")}</span>
        <div role="radiogroup" className="flex rounded-lg bg-white/[0.07] p-0.5">
          {[false, true].map((mode) => (
            <button
              key={String(mode)}
              type="button"
              role="radio"
              aria-checked={advanced === mode}
              onClick={() => setAdvanced(mode)}
              className={cx(
                "rounded-md px-2.5 py-0.5 text-[11.5px] transition-colors",
                advanced === mode ? "bg-white/15 text-white" : "text-white/55 hover:text-white",
              )}
            >
              {t(mode ? "info.advanced" : "info.basic")}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-6 pt-3">
        {/* Header: Inline Editable Filename, Timestamp, Favorite & Rating, Camera & Lens */}
        <div>
          {editingField === "name" ? (
            <div className="flex items-center gap-1">
              <input
                autoFocus
                type="text"
                value={draftValue}
                disabled={savingField}
                onChange={(e) => setDraftValue(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") void commitInlineEdit();
                  else if (e.key === "Escape") setEditingField(null);
                }}
                className="h-7 min-w-0 flex-1 rounded-md border border-white/25 bg-white/[0.08] px-2 text-[12.5px] font-medium text-white outline-none focus:border-accent"
              />
              {splitStemExt(displayFileName).ext && (
                <span className="shrink-0 text-[11px] text-white/45">
                  {splitStemExt(displayFileName).ext}
                </span>
              )}
              <button
                type="button"
                disabled={savingField}
                title={t("common.save")}
                onClick={() => void commitInlineEdit()}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded bg-accent text-white hover:bg-accent-strong"
              >
                <Check size={12} />
              </button>
              <button
                type="button"
                title={t("common.cancel")}
                onClick={() => setEditingField(null)}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded text-white/55 hover:bg-white/10 hover:text-white"
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              title={t("info.inlineEditHint")}
              onClick={() => {
                setDraftValue(splitStemExt(displayFileName).stem);
                setEditingField("name");
              }}
              className="group flex w-full items-start justify-between gap-1.5 rounded-md px-1 -mx-1 py-0.5 text-left transition hover:bg-white/[0.06]"
            >
              <span className="break-all text-[13px] font-medium leading-snug text-white">
                {displayFileName}
              </span>
              <Pencil
                size={11}
                className="mt-1 shrink-0 text-white/35 opacity-0 transition group-hover:opacity-100"
              />
            </button>
          )}

          {editingField === "time" ? (
            <div className="mt-1.5 flex items-center gap-1">
              <input
                autoFocus
                type="datetime-local"
                step="1"
                value={draftValue}
                disabled={savingField}
                onChange={(e) => setDraftValue(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") void commitInlineEdit();
                  else if (e.key === "Escape") setEditingField(null);
                }}
                className="h-7 min-w-0 flex-1 rounded-md border border-white/25 bg-white/[0.08] px-2 text-[11.5px] text-white outline-none focus:border-accent [color-scheme:dark]"
              />
              <button
                type="button"
                disabled={savingField}
                title={t("common.save")}
                onClick={() => void commitInlineEdit()}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded bg-accent text-white hover:bg-accent-strong"
              >
                <Check size={12} />
              </button>
              <button
                type="button"
                title={t("common.cancel")}
                onClick={() => setEditingField(null)}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded text-white/55 hover:bg-white/10 hover:text-white"
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <div className="tabular mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-white/60">
              <button
                type="button"
                title={t("info.inlineEditHint")}
                onClick={() => {
                  setDraftValue(toDatetimeLocalValue(displayTakenAt));
                  setEditingField("time");
                }}
                className="group inline-flex items-center gap-1 rounded px-1 -ml-1 py-0.5 text-left transition hover:bg-white/[0.07] hover:text-white"
              >
                <span>
                  {formatDateTime(displayTakenAt, lang)}
                  {info?.subsec_time_original ? `.${info.subsec_time_original.slice(0, 3)}` : ""}
                </span>
                <Pencil size={10.5} className="text-white/40 opacity-0 transition group-hover:opacity-100" />
              </button>
              {info?.offset_time_original && (
                <span className="rounded bg-white/[0.07] px-1.5 py-0.2 text-[10.5px] text-white/70">
                  UTC{info.offset_time_original}
                </span>
              )}
              {onEditTime && (
                <button
                  type="button"
                  title={t("batch.adjustTime")}
                  onClick={() => onEditTime(item.id, displayTakenAt)}
                  className="inline-flex size-5 items-center justify-center rounded text-white/45 transition hover:bg-white/10 hover:text-white"
                >
                  <Clock size={11.5} />
                </button>
              )}
            </div>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-white/[0.09] px-1.5 py-0.5 text-[10.5px] font-medium text-white/85">
              {item.format.toUpperCase()}
            </span>
            {item.live && (
              <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                LIVE
              </span>
            )}
            {item.has_edit && (
              <span className="inline-flex items-center gap-1 rounded bg-sky-400/20 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-300">
                <Sparkles size={10} />
                {t("info.editedBadge")}
              </span>
            )}
            <button
              type="button"
              title={localFavorite ? t("batch.unfavorite") : t("batch.favorite")}
              onClick={() => void handleToggleInlineFavorite()}
              className={cx(
                "inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium transition",
                localFavorite
                  ? "bg-rose-500/25 text-rose-300 hover:bg-rose-500/35"
                  : "bg-white/[0.06] text-white/45 hover:bg-white/12 hover:text-white/80",
              )}
            >
              <Heart size={10.5} fill={localFavorite ? "currentColor" : "none"} />
            </button>
            <span className="inline-flex items-center rounded bg-white/[0.06] px-1 py-0.5">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  title={t("rating.set", { n })}
                  onClick={() => void handleInlineRate(n)}
                  className={cx(
                    "p-[1.5px] transition",
                    n <= localRating ? "text-amber-300" : "text-white/25 hover:text-white/65",
                  )}
                >
                  <Star size={10.5} fill={n <= localRating ? "currentColor" : "none"} />
                </button>
              ))}
            </span>
            {colorSpaceLabel && (
              <span className="rounded bg-white/[0.07] px-1.5 py-0.5 text-[10.5px] text-white/75">
                {colorSpaceLabel}
              </span>
            )}
          </div>

          {(camDisplay || lensDisplay || info?.software) && (
            <div className="mt-3 rounded-lg bg-white/[0.04] px-3 py-2 text-[12px]">
              {camDisplay && <div className="font-medium text-white">{camDisplay}</div>}
              {lensDisplay && <div className="mt-0.5 text-[11.5px] text-white/65">{lensDisplay}</div>}
              {info?.lens_spec && lensDisplay !== info.lens_spec && !lensDisplay?.includes(info.lens_spec) && (
                <div className="tabular mt-0.5 text-[11px] text-white/45">{info.lens_spec}</div>
              )}
              {info?.software && (
                <div className="mt-1 text-[11px] text-white/45">
                  {t("info.software")}: {info.software}
                </div>
              )}
            </div>
          )}
        </div>

        {/* RGB Histogram */}
        {isImage && (
          <section>
            {measured ? (
              <>
                <HistogramPlot data={measured} channels={RGB} height={84} />
                <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-white/50">
                  <span>{t("info.shadows")}</span>
                  <span className="flex gap-2.5">
                    {RGB.map((c) => (
                      <span key={c} className="flex items-center gap-1">
                        <span className="size-1.5 rounded-full" style={{ background: CHANNELS[c] }} />
                        {c.toUpperCase()}
                      </span>
                    ))}
                  </span>
                  <span>{t("info.highlights")}</span>
                </div>
              </>
            ) : (
              <div className="flex h-[84px] items-center justify-center rounded-md bg-white/[0.05] text-[11.5px] text-white/50">
                {histogram === "error" ? t("info.histogramFailed") : t("common.loading")}
              </div>
            )}
          </section>
        )}

        {/* Per-channel histograms in Advanced mode */}
        {advanced && measured && (
          <section className="space-y-2.5">
            {(["luma", "r", "g", "b"] as Channel[]).map((c) => (
              <div key={c}>
                <div className="mb-1 text-[10.5px] text-white/50">{t(`info.channel.${c}` as MessageKey)}</div>
                <HistogramPlot data={measured} channels={SINGLE[c]} height={38} />
              </div>
            ))}
            <div>
              <Row label={t("info.mean")} value={percent(measured.mean)} />
              <Row label={t("info.clippedShadows")} value={percent(measured.shadows)} />
              <Row label={t("info.clippedHighlights")} value={percent(measured.highlights)} />
            </div>
          </section>
        )}

        {/* Dominant Colour Card */}
        {detail?.color_palette && item.media_type !== "audio" && (
          <section className="space-y-1.5">
            <SectionTitle>{t("inspector.palette")}</SectionTitle>
            <PhotoColorCard palette={detail.color_palette} buckets={detail.color_buckets} darkOverlay />
          </section>
        )}

        {/* Exposure & Optics: Visual Camera Gauges (default) or Compact 6-Tile Numeric Grid */}
        {isImage &&
          (shutterDisplay ||
            apertureDisplay ||
            isoDisplay ||
            focal ||
            info?.exposure_bias != null ||
            info?.light_value != null) && (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium tracking-wide text-white/45">
                  {t("info.vis.sectionTitle")}
                </span>
                <div role="radiogroup" className="flex rounded-md bg-white/[0.07] p-0.5">
                  {([true, false] as const).map((vis) => (
                    <button
                      key={String(vis)}
                      type="button"
                      role="radio"
                      aria-checked={visualMode === vis}
                      onClick={() => setVisualMode(vis)}
                      className={cx(
                        "rounded px-2 py-0.5 text-[10.5px] transition-colors",
                        visualMode === vis
                          ? "bg-white/15 font-medium text-white"
                          : "text-white/50 hover:text-white",
                      )}
                    >
                      {t(vis ? "info.vis.visual" : "info.vis.numeric")}
                    </button>
                  ))}
                </div>
              </div>

              {visualMode ? (
                <PhotoExposureVisual
                  fNumber={info?.f_number}
                  apertureText={detail?.aperture}
                  exposureTime={info?.exposure_time}
                  shutterText={detail?.shutter_speed}
                  iso={info?.iso ?? detail?.iso}
                  focalLength={info?.focal_length}
                  focalText={detail?.focal_length}
                  focalLength35mm={info?.focal_length_35mm}
                  exposureBias={info?.exposure_bias}
                  lightValue={info?.light_value}
                  dark
                />
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  <Stat label={t("info.shutter")} value={shutterDisplay} />
                  <Stat label={t("info.aperture")} value={apertureDisplay} />
                  <Stat label="ISO" value={isoDisplay} />
                  <Stat label={t("info.focal")} value={focal} sub={focal35Sub} />
                  <Stat
                    label={t("info.bias")}
                    value={typeof info?.exposure_bias === "number" ? `${signed(info.exposure_bias, 1)} EV` : null}
                  />
                  <Stat
                    label={t("info.lightValue")}
                    value={typeof info?.light_value === "number" ? `${info.light_value.toFixed(1)}` : null}
                  />
                </div>
              )}
            </section>
          )}

        {/* GPS Location, Altitude, Compass & Environmental Sensors */}
        {(hasLocationSection || (item.media_type !== "audio" && Boolean(onEditLocation))) && (
          <section className="rounded-xl border border-white/[0.07] bg-white/[0.03] p-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-white/45">
                <MapPin size={12} className="text-sky-400" />
                <span>{t("info.sectionLocation")}</span>
              </div>
              {onEditLocation && (
                <button
                  type="button"
                  onClick={() => onEditLocation(item.id, gpsLat, gpsLon, placeName ?? null)}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-white/55 transition hover:bg-white/10 hover:text-white"
                >
                  <Pencil size={10.5} />
                  <span>{gpsLat !== null ? t("geo.edit") : t("geo.set")}</span>
                </button>
              )}
            </div>
            <div>
              {/* Inline Editable Place Name */}
              {editingField === "place" ? (
                <div className="my-1 flex items-center gap-1">
                  <input
                    autoFocus
                    type="text"
                    value={draftValue}
                    disabled={savingField}
                    placeholder={t("info.addPlace")}
                    onChange={(e) => setDraftValue(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") void commitInlineEdit();
                      else if (e.key === "Escape") setEditingField(null);
                    }}
                    className="h-7 min-w-0 flex-1 rounded-md border border-white/25 bg-white/[0.08] px-2 text-[11.5px] text-white placeholder:text-white/35 outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    disabled={savingField}
                    title={t("common.save")}
                    onClick={() => void commitInlineEdit()}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded bg-accent text-white hover:bg-accent-strong"
                  >
                    <Check size={12} />
                  </button>
                  <button
                    type="button"
                    title={t("common.cancel")}
                    onClick={() => setEditingField(null)}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded text-white/55 hover:bg-white/10 hover:text-white"
                  >
                    <X size={12} />
                  </button>
                </div>
              ) : (
                <Row
                  label={t("info.place")}
                  highlight={Boolean(placeName)}
                  value={
                    <button
                      type="button"
                      title={t("info.inlineEditHint")}
                      onClick={() => {
                        setDraftValue(placeName ?? "");
                        setEditingField("place");
                      }}
                      className={cx(
                        "group inline-flex items-center gap-1 rounded px-1 -mr-1 py-0.5 text-right transition hover:bg-white/[0.08]",
                        placeName ? "text-white" : "text-white/40 hover:text-white/75",
                      )}
                    >
                      <span className="break-words">{placeName || t("info.addPlace")}</span>
                      <Pencil size={10} className="shrink-0 opacity-0 transition group-hover:opacity-100" />
                    </button>
                  }
                />
              )}
              {typeof info?.gps_altitude === "number" && (
                <Row
                  label={t("info.altitude")}
                  highlight
                  value={
                    <span className="inline-flex items-center gap-1 text-emerald-300">
                      <Mountain size={12} />
                      <span>{formatAltitude(info.gps_altitude, t)}</span>
                    </span>
                  }
                />
              )}
              {typeof info?.relative_altitude === "number" && (
                <Row
                  label={t("info.relativeAltitude")}
                  value={`${signed(info.relative_altitude, 1)} m`}
                />
              )}
              {/* Inline Editable GPS Coordinates */}
              {editingField === "coords" ? (
                <div className="my-1 flex items-center gap-1">
                  <input
                    autoFocus
                    type="text"
                    value={draftValue}
                    disabled={savingField}
                    placeholder={t("info.coordsPlaceholder")}
                    onChange={(e) => setDraftValue(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") void commitInlineEdit();
                      else if (e.key === "Escape") setEditingField(null);
                    }}
                    className="h-7 min-w-0 flex-1 rounded-md border border-white/25 bg-white/[0.08] px-2 font-mono text-[11px] text-white placeholder:text-white/35 outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    disabled={savingField}
                    title={t("common.save")}
                    onClick={() => void commitInlineEdit()}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded bg-accent text-white hover:bg-accent-strong"
                  >
                    <Check size={12} />
                  </button>
                  <button
                    type="button"
                    title={t("common.cancel")}
                    onClick={() => setEditingField(null)}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded text-white/55 hover:bg-white/10 hover:text-white"
                  >
                    <X size={12} />
                  </button>
                </div>
              ) : (
                <Row
                  label={t("info.coordinates")}
                  value={
                    <button
                      type="button"
                      title={t("info.inlineEditHint")}
                      onClick={() => {
                        setDraftValue(
                          gpsLat !== null && gpsLon !== null
                            ? `${gpsLat.toFixed(6)}, ${gpsLon.toFixed(6)}`
                            : "",
                        );
                        setEditingField("coords");
                      }}
                      className={cx(
                        "group inline-flex items-center gap-1 rounded px-1 -mr-1 py-0.5 text-right transition hover:bg-white/[0.08]",
                        gpsLat !== null && gpsLon !== null
                          ? "text-white/90"
                          : "text-white/40 hover:text-white/75",
                      )}
                    >
                      <span>
                        {gpsLat !== null && gpsLon !== null
                          ? formatGpsHuman(gpsLat, gpsLon)
                          : t("info.addCoords")}
                      </span>
                      <Pencil size={10} className="shrink-0 opacity-0 transition group-hover:opacity-100" />
                    </button>
                  }
                  action={
                    gpsLat !== null && gpsLon !== null ? (
                      <button
                        type="button"
                        title={t("info.copyCoords")}
                        onClick={() =>
                          copyText(
                            `${gpsLat.toFixed(6)}, ${gpsLon.toFixed(6)}`,
                            "coords",
                            "info.coordsCopied",
                          )
                        }
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded text-white/50 transition hover:bg-white/10 hover:text-white"
                      >
                        {copiedKey === "coords" ? <Check size={11} /> : <Copy size={11} />}
                      </button>
                    ) : undefined
                  }
                />
              )}
              {typeof info?.gps_direction === "number" && (
                <Row
                  label={t("info.direction")}
                  value={
                    <span className="inline-flex items-center gap-1">
                      <Compass size={11.5} className="text-white/60" />
                      <span>{formatCompassHeading(info.gps_direction, info.gps_direction_ref, t)}</span>
                    </span>
                  }
                />
              )}
              {typeof info?.elevation_angle_deg === "number" && (
                <Row label={t("info.elevationAngle")} value={`${signed(info.elevation_angle_deg, 1)}°`} />
              )}
              {typeof info?.gps_speed_kmh === "number" && (
                <Row label={t("info.speed")} value={`${+info.gps_speed_kmh.toFixed(1)} km/h`} />
              )}
              {typeof info?.gps_h_error === "number" && (
                <Row label={t("info.gpsAccuracy")} value={`±${+info.gps_h_error.toFixed(1)} m`} />
              )}
              {typeof info?.gps_dop === "number" && advanced && (
                <Row label={t("info.gpsDop")} value={+info.gps_dop.toFixed(2)} />
              )}
              {info?.gps_satellites && (
                <Row label={t("info.gpsSatellites")} value={info.gps_satellites} />
              )}
              {info?.gps_datum && advanced && (
                <Row label={t("info.gpsDatum")} value={info.gps_datum} />
              )}
              {info?.gps_timestamp && advanced && (
                <Row label={t("info.gpsTime")} value={info.gps_timestamp} />
              )}
              {typeof info?.temperature_c === "number" && (
                <Row label={t("info.temperature")} value={`${+info.temperature_c.toFixed(1)} °C`} />
              )}
              {typeof info?.humidity_pct === "number" && (
                <Row label={t("info.humidity")} value={`${+info.humidity_pct.toFixed(0)}%`} />
              )}
              {typeof info?.pressure_hpa === "number" && (
                <Row label={t("info.pressure")} value={`${+info.pressure_hpa.toFixed(1)} hPa`} />
              )}
              {typeof info?.water_depth_m === "number" && (
                <Row label={t("info.waterDepth")} value={`${+info.water_depth_m.toFixed(1)} m`} />
              )}
              {gpsLat !== null && gpsLon !== null && onViewOnMap && (
                <button
                  type="button"
                  onClick={() => onViewOnMap(gpsLat, gpsLon, item.id)}
                  className="mt-2.5 flex h-7 w-full items-center justify-center gap-1.5 rounded-lg bg-white/[0.08] px-2.5 text-[11.5px] font-medium text-white/90 transition hover:bg-white/[0.15] hover:text-white"
                >
                  <MapPin size={12} />
                  <span>{t("inspector.viewOnMap")}</span>
                </button>
              )}
            </div>
          </section>
        )}

        {/* Historical Shooting Weather (online only, silently hidden offline) */}
        {item.media_type !== "audio" && (
          <PhotoWeatherCard
            mediaId={item.id}
            gpsLat={gpsLat}
            gpsLon={gpsLon}
            takenAt={detail?.taken_at ?? item.taken_at}
            advanced={advanced}
          />
        )}

        {/* Complete Shooting & Optical Details */}
        {isImage && (
          <section>
            <SectionTitle>{t("info.sectionShooting")}</SectionTitle>
            <Row
              label={t("info.focal35")}
              value={info?.focal_length_35mm ? `${info.focal_length_35mm}mm` : null}
            />
            <Row
              label={t("info.maxAperture")}
              value={info?.max_aperture ? `f/${+info.max_aperture.toFixed(1)}` : null}
            />
            <Row label={t("info.program")} value={named("program", info?.exposure_program)} />
            <Row label={t("info.exposureMode")} value={named("expMode", info?.exposure_mode)} />
            <Row label={t("info.metering")} value={named("metering", info?.metering_mode)} />
            <Row label={t("info.whiteBalance")} value={named("wb", info?.white_balance)} />
            <Row label={t("info.lightSource")} value={named("light", info?.light_source)} />
            <Row
              label={t("info.flash")}
              value={
                typeof info?.flash_fired === "boolean"
                  ? t(info.flash_fired ? "info.flashOn" : "info.flashOff")
                  : null
              }
            />
            <Row label={t("info.sceneType")} value={named("scene", info?.scene_capture_type)} />
            <Row label={t("info.customRendered")} value={named("rendered", info?.custom_rendered)} />
            <Row
              label={t("info.digitalZoom")}
              value={info?.digital_zoom_ratio ? `${+info.digital_zoom_ratio.toFixed(2)}×` : null}
            />
            <Row
              label={t("info.subjectDistance")}
              value={info?.subject_distance ? `${+info.subject_distance.toFixed(2)} m` : null}
            />
            {advanced && typeof info?.brightness_value === "number" && (
              <Row label={t("info.brightness")} value={`${signed(info.brightness_value, 2)} EV`} />
            )}
            <Row label={t("info.colorSpace")} value={colorSpaceLabel} />
            <Row
              label={t("info.bitDepth")}
              value={info?.bits_per_sample ? `${info.bits_per_sample}-bit` : null}
            />
            {advanced && info?.dpi && (
              <Row label={t("info.dpi")} value={`${Math.round(info.dpi)} DPI`} />
            )}
            {advanced && info?.orientation && (
              <Row label={t("info.orientation")} value={String(info.orientation)} />
            )}
          </section>
        )}

        {/* File & Media Stream Specs */}
        <section>
          <SectionTitle>{t("info.sectionMedia")}</SectionTitle>
          {width > 0 && height > 0 && (
            <Row
              label={t("info.dimensions")}
              value={`${width} × ${height}${isImage ? ` · ${megapixels.toFixed(1)} MP` : ""}`}
            />
          )}
          {aspectRatio && <Row label={t("info.aspectRatio")} value={aspectRatio} />}
          {!isImage && (detail?.duration_ms ?? item.duration_ms) ? (
            <Row
              label={t("inspector.duration")}
              value={formatDuration((detail?.duration_ms ?? item.duration_ms)!)}
            />
          ) : null}
          {!isImage && info?.frame_rate && (
            <Row label={t("info.frameRate")} value={`${+info.frame_rate.toFixed(2)} fps`} />
          )}
          {!isImage && detail?.video_codec && (
            <Row
              label={t("inspector.videoCodec")}
              value={
                info?.video_profile
                  ? `${detail.video_codec} (${info.video_profile})`
                  : detail.video_codec
              }
            />
          )}
          {!isImage && info?.pixel_format && (
            <Row
              label={t("info.pixelFormat")}
              value={
                info.bits_per_sample
                  ? `${info.pixel_format} · ${info.bits_per_sample}-bit`
                  : info.pixel_format
              }
            />
          )}
          {!isImage && colorSpaceLabel && (
            <Row label={t("info.colorSpace")} value={colorSpaceLabel} />
          )}
          {!isImage && detail?.bitrate ? (
            <Row
              label={t("inspector.bitrate")}
              value={
                detail.bitrate >= 1_000_000
                  ? `${(detail.bitrate / 1_000_000).toFixed(1)} Mbps`
                  : `${Math.round(detail.bitrate / 1000)} kbps`
              }
            />
          ) : null}
          {!isImage && detail?.audio_codec && (
            <Row label={t("inspector.audioCodec")} value={detail.audio_codec} />
          )}
          {!isImage && info?.audio_sample_rate && (
            <Row
              label={t("info.sampleRate")}
              value={`${+(info.audio_sample_rate / 1000).toFixed(1)} kHz`}
            />
          )}
          {!isImage && info?.audio_channels && (
            <Row
              label={t("info.channels")}
              value={
                info.audio_channels === 2
                  ? t("info.stereo")
                  : info.audio_channels === 1
                    ? t("info.mono")
                    : `${info.audio_channels} ch`
              }
            />
          )}
          <Row
            label={t("info.file")}
            value={`${item.format.toUpperCase()} · ${formatSize(detail?.size_bytes ?? item.size_bytes)}`}
          />
          {detail?.compressed_size && (
            <Row
              label={t("inspector.compression")}
              value={`${formatSize(detail.size_bytes)} → ${formatSize(detail.compressed_size)}`}
            />
          )}
          {detail?.modified_at ? (
            <Row label={t("info.modifiedAt")} value={formatDateTime(detail.modified_at, lang)} />
          ) : null}
          {advanced && detail?.created_at ? (
            <Row label={t("info.indexedAt")} value={formatDateTime(detail.created_at, lang)} />
          ) : null}
        </section>

        {/* Library Attribution: Faces, Pets, Inline Editable Tags, Albums */}
        <section className="space-y-2.5">
          <SectionTitle>{t("info.sectionLibrary")}</SectionTitle>
          {faces.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {faces.map((f) => (
                <span
                  key={f.id}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.08] py-0.5 pl-0.5 pr-2.5 text-[11.5px] text-white/90"
                >
                  <img src={faceUrl(f.id)} alt="" className="size-5 rounded-full object-cover" />
                  <span>{f.person_name ?? "?"}</span>
                </span>
              ))}
            </div>
          )}
          {pets.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {pets.map((p) => (
                <span
                  key={p.id}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.08] py-0.5 pl-0.5 pr-2.5 text-[11.5px] text-white/90"
                >
                  <img src={petUrl(p.id)} alt="" className="size-5 rounded-full object-cover" />
                  <span>{p.pet_name ?? t(`pets.${p.species}` as MessageKey)}</span>
                </span>
              ))}
            </div>
          )}
          <div className="space-y-1.5">
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-md bg-white/[0.08] py-0.5 pl-2 pr-1 text-[11px] text-white/85"
                  >
                    <span>#{tag}</span>
                    <button
                      type="button"
                      aria-label={`${t("common.remove")} ${tag}`}
                      onClick={() => void removeInlineTag(tag)}
                      className="inline-flex size-3.5 items-center justify-center rounded text-white/45 transition hover:bg-white/15 hover:text-white"
                    >
                      <X size={9.5} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <input
              type="text"
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void addInlineTag();
                }
              }}
              placeholder={t("lightbox.tagsPlaceholder")}
              className="h-7 w-full rounded-md border border-white/[0.09] bg-white/[0.04] px-2.5 text-[11.5px] text-white placeholder:text-white/35 outline-none transition focus:border-white/30"
            />
          </div>
          {albums.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {albums.map((a) => (
                <span
                  key={a.id}
                  className="rounded-md border border-white/[0.12] px-2 py-0.5 text-[11px] text-white/80"
                >
                  {a.name}
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Serial Numbers, Authorship, Copyright & SHA-256 */}
        {(info?.artist ||
          info?.copyright ||
          info?.description ||
          (advanced && (info?.body_serial || info?.lens_serial || detail?.sha256))) && (
          <section>
            <SectionTitle>{t("info.sectionAuthor")}</SectionTitle>
            <Row label={t("info.artist")} value={info?.artist} />
            <Row label={t("info.copyright")} value={info?.copyright} />
            <Row label={t("info.description")} value={info?.description} />
            {advanced && <Row label={t("info.bodySerial")} value={info?.body_serial} />}
            {advanced && <Row label={t("info.lensSerial")} value={info?.lens_serial} />}
            {advanced && detail?.sha256 && (
              <Row label={t("info.sha256")} value={`${detail.sha256.slice(0, 16)}…`} />
            )}
          </section>
        )}

        {/* File Path & Reveal / Copy Actions */}
        {detail && (
          <section className="space-y-2">
            <div>
              <div className="flex items-center justify-between text-[10.5px] text-white/50">
                <span>{t("info.path")}</span>
                <button
                  type="button"
                  onClick={() => copyText(detail.abs_path, "path", "info.pathCopied")}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-white/55 transition hover:bg-white/10 hover:text-white"
                >
                  {copiedKey === "path" ? <Check size={10.5} /> : <Copy size={10.5} />}
                  <span>{t("info.copyPath")}</span>
                </button>
              </div>
              <div className="mt-1 break-all rounded-lg bg-white/[0.04] px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-white/75">
                {detail.abs_path}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void revealMediaWithFeedback(item.id, t, detail.abs_path)}
              className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-white/[0.08] px-3 text-[12px] font-medium text-white/90 transition-colors hover:bg-white/[0.15] hover:text-white active:bg-white/[0.2]"
            >
              <FolderOpen size={13} />
              <span>{t("batch.reveal")}</span>
            </button>
          </section>
        )}

        {/* Complete Raw EXIF / Container Fields Browser (Searchable + Grouped) */}
        {info && info.tags.length > 0 && (
          <details key={advanced ? "open" : "closed"} open={advanced} className="group rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
            <summary className="cursor-pointer select-none text-[12px] font-medium text-white/80 hover:text-white">
              {t("info.allTags", { n: info.tags.length })}
            </summary>
            <div className="mt-2.5 space-y-2">
              <div className="relative">
                <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-white/40" />
                <input
                  type="text"
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  placeholder={t("info.searchTags")}
                  className="h-7 w-full rounded-md border border-white/[0.1] bg-black/30 pl-7 pr-2 text-[11.5px] text-white placeholder:text-white/35 focus:border-white/30 focus:outline-none"
                />
              </div>
              <div className="flex gap-1">
                {(["all", "exif", "gps", "image"] as const).map((g) => {
                  const labelKey =
                    g === "all"
                      ? "info.groupAll"
                      : g === "exif"
                        ? "info.groupExif"
                        : g === "gps"
                          ? "info.groupGps"
                          : "info.groupImage";
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setTagGroup(g)}
                      className={cx(
                        "rounded px-2 py-0.5 text-[10.5px] transition",
                        tagGroup === g
                          ? "bg-white/15 font-medium text-white"
                          : "text-white/50 hover:bg-white/[0.06] hover:text-white/80",
                      )}
                    >
                      {t(labelKey)}
                    </button>
                  );
                })}
              </div>
              <div className="max-h-72 divide-y divide-white/[0.05] overflow-y-auto pr-0.5">
                {filteredTags.map((tag, i) => (
                  <Row key={`${tag.group}-${tag.name}-${i}`} label={tag.name} value={tag.value} />
                ))}
              </div>
            </div>
          </details>
        )}

        {isImage &&
          info &&
          !info.f_number &&
          !info.exposure_time &&
          !info.iso &&
          info.tags.length === 0 && (
            <p className="text-[11.5px] leading-relaxed text-white/45">{t("info.noExif")}</p>
          )}
      </div>
    </aside>
  );
}

/** "Sony ILCE-7M4", without repeating a maker that the model name already contains. */
export function cameraName(m: Pick<MediaItem, "camera_make" | "camera_model">): string {
  const make = m.camera_make ?? "";
  const model = m.camera_model ?? "";
  if (!make || model.toLowerCase().startsWith(make.split(" ")[0]!.toLowerCase())) return model || make;
  return `${make} ${model}`.trim();
}
