import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Heart,
  Info,
  Maximize2,
  Pause,
  Play,
  ScanFace,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  compressedUrl,
  type FaceDetection,
  type MediaItem,
  mediaUrl,
  type Person,
  thumbUrl,
} from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useLang, useT } from "../lib/i18n";
import { formatDuration, formatSize } from "../lib/platform";
import { useUi } from "../lib/store";
import { toast } from "./Toast";
import { Button, cx, IconButton, Modal, Select, TextInput } from "./ui";

interface LightboxProps {
  items: MediaItem[];
  persons: Person[];
  onToggleFavorite: (ids: string[], fav: boolean) => void;
  onRefresh: () => void;
}

export function Lightbox({ items, persons, onToggleFavorite, onRefresh }: LightboxProps) {
  const t = useT();
  const lang = useLang();
  const mediaId = useUi((s) => s.lightboxMediaId);
  const initialCompare = useUi((s) => s.lightboxCompare);
  const openLightbox = useUi((s) => s.openLightbox);
  const setInspectorOpen = useUi((s) => s.setInspectorOpen);
  const inspectorOpen = useUi((s) => s.inspectorOpen);

  const index = useMemo(() => items.findIndex((x) => x.id === mediaId), [items, mediaId]);
  const item = index >= 0 ? items[index] : null;

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const [slideshow, setSlideshow] = useState(false);
  const [showFaces, setShowFaces] = useState(true);
  const [compareMode, setCompareMode] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [faces, setFaces] = useState<FaceDetection[]>([]);
  const [editingFace, setEditingFace] = useState<FaceDetection | null>(null);
  const [personNameInput, setPersonNameInput] = useState("");
  const [selectedPersonId, setSelectedPersonId] = useState<string>("");

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCompareMode(Boolean(initialCompare && item?.compressed_path));
  }, [mediaId, initialCompare, item?.compressed_path]);

  useEffect(() => {
    if (!item) return;
    setInspectorOpen(useUi.getState().inspectorOpen, item.id);
    void api.getMediaDetail(item.id).then((d) => setFaces(d.faces)).catch(() => setFaces([]));
  }, [item, setInspectorOpen]);

  // Slideshow timer
  useEffect(() => {
    if (!slideshow || !item || items.length < 2) return;
    const timer = setInterval(() => {
      const next = items[(index + 1) % items.length];
      if (next) openLightbox(next.id);
    }, 3500);
    return () => clearInterval(timer);
  }, [slideshow, item, items, index, openLightbox]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (editingFace) return;
      if (e.key === "Escape") {
        setSlideshow(false);
        openLightbox(null);
      } else if (e.key === "ArrowRight" && items.length > 1) {
        const next = items[(index + 1) % items.length];
        if (next) openLightbox(next.id);
      } else if (e.key === "ArrowLeft" && items.length > 1) {
        const prev = items[(index - 1 + items.length) % items.length];
        if (prev) openLightbox(prev.id);
      } else if (e.key === " ") {
        e.preventDefault();
        setSlideshow((v) => !v);
      } else if (e.key.toLowerCase() === "f") {
        onToggleFavorite([item.id], !item.is_favorite);
      } else if (e.key.toLowerCase() === "i") {
        setInspectorOpen(!useUi.getState().inspectorOpen, item.id);
      } else if (e.key === "+" || e.key === "=") {
        setZoom((z) => Math.min(5, +(z + 0.35).toFixed(2)));
      } else if (e.key === "-") {
        setZoom((z) => Math.max(1, +(z - 0.35).toFixed(2)));
      } else if (e.key === "0") {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, items, index, editingFace, openLightbox, onToggleFavorite, setInspectorOpen]);

  if (!item) return null;

  const hasCompare = Boolean(item.compressed_path && item.media_type === "image");
  const savedBytes = item.compressed_size ? Math.max(0, item.size_bytes - item.compressed_size) : 0;
  const savedPct = item.size_bytes > 0 ? Math.round((savedBytes / item.size_bytes) * 100) : 0;

  const saveFaceAssignment = async () => {
    if (!editingFace) return;
    try {
      if (selectedPersonId === "__new__") {
        const trimmed = personNameInput.trim();
        if (!trimmed) return;
        await api.createPerson(trimmed, editingFace.id);
      } else if (selectedPersonId) {
        await api.assignFace(editingFace.id, selectedPersonId);
      }
      const d = await api.getMediaDetail(item.id);
      setFaces(d.faces);
      onRefresh();
      setEditingFace(null);
      toast(t("common.done"));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  return (
    <div className="anim-fade fixed inset-0 z-50 flex flex-col bg-overlay-lightbox text-white backdrop-blur-md">
      {/* Top translucent HUD */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-white/10 bg-black/40 px-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="truncate text-[13.5px] font-medium text-white">{item.file_name}</span>
          <span className="tabular hidden text-[12px] text-white/60 sm:inline">
            {formatDateTime(item.taken_at, lang)} · {item.width}×{item.height} · {formatSize(item.size_bytes)}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {item.media_type === "image" && (
            <>
              <IconButton
                label={t("lightbox.zoomOut")}
                onClick={() => setZoom((z) => Math.max(1, +(z - 0.35).toFixed(2)))}
                className="text-white/80 hover:bg-white/10 hover:text-white"
              >
                <ZoomOut size={16} />
              </IconButton>
              <span className="tabular w-11 text-center text-[11.5px] text-white/70">
                {Math.round(zoom * 100)}%
              </span>
              <IconButton
                label={t("lightbox.zoomIn")}
                onClick={() => setZoom((z) => Math.min(5, +(z + 0.35).toFixed(2)))}
                className="text-white/80 hover:bg-white/10 hover:text-white"
              >
                <ZoomIn size={16} />
              </IconButton>
              <IconButton
                label={t("lightbox.fit")}
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="text-white/80 hover:bg-white/10 hover:text-white"
              >
                <Maximize2 size={15} />
              </IconButton>
            </>
          )}

          {faces.length > 0 && item.media_type === "image" && (
            <IconButton
              label={t("lightbox.faces")}
              active={showFaces}
              onClick={() => setShowFaces((v) => !v)}
              className="text-white/80 hover:bg-white/10 hover:text-white"
            >
              <ScanFace size={16} />
            </IconButton>
          )}

          {hasCompare && (
            <IconButton
              label={t("lightbox.compare")}
              active={compareMode}
              onClick={() => setCompareMode((v) => !v)}
              className="text-white/80 hover:bg-white/10 hover:text-white"
            >
              <Columns2 size={16} />
            </IconButton>
          )}

          <IconButton
            label={slideshow ? t("lightbox.stopSlideshow") : t("lightbox.slideshow")}
            active={slideshow}
            onClick={() => setSlideshow((v) => !v)}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            {slideshow ? <Pause size={15} /> : <Play size={15} />}
          </IconButton>

          <IconButton
            label={item.is_favorite ? t("batch.unfavorite") : t("batch.favorite")}
            onClick={() => onToggleFavorite([item.id], !item.is_favorite)}
            className={cx(
              "hover:bg-white/10",
              item.is_favorite ? "text-rose-400" : "text-white/80 hover:text-white",
            )}
          >
            <Heart size={16} fill={item.is_favorite ? "currentColor" : "none"} />
          </IconButton>

          <IconButton
            label={t("lightbox.info")}
            active={inspectorOpen}
            onClick={() => setInspectorOpen(!inspectorOpen, item.id)}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            <Info size={16} />
          </IconButton>

          <div className="mx-1 h-4 w-px bg-white/15" />

          <IconButton
            label={t("lightbox.close")}
            shortcut="Esc"
            onClick={() => {
              setSlideshow(false);
              openLightbox(null);
            }}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            <X size={17} />
          </IconButton>
        </div>
      </div>

      {/* Center Stage */}
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4"
        onWheel={(e) => {
          if (item.media_type !== "image" || compareMode) return;
          const next = Math.max(1, Math.min(5, +(zoom + (e.deltaY < 0 ? 0.2 : -0.2)).toFixed(2)));
          setZoom(next);
          if (next === 1) setPan({ x: 0, y: 0 });
        }}
        onPointerDown={(e) => {
          if (zoom <= 1 || compareMode) return;
          dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          setPan({
            x: dragRef.current.px + (e.clientX - dragRef.current.x),
            y: dragRef.current.py + (e.clientY - dragRef.current.y),
          });
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
      >
        {/* Left / Right nav arrows */}
        {items.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => {
                const prev = items[(index - 1 + items.length) % items.length];
                if (prev) openLightbox(prev.id);
              }}
              className="absolute left-4 z-20 flex size-10 items-center justify-center rounded-full bg-black/45 text-white/80 backdrop-blur-xs transition hover:bg-black/75 hover:text-white"
            >
              <ChevronLeft size={22} />
            </button>
            <button
              type="button"
              onClick={() => {
                const next = items[(index + 1) % items.length];
                if (next) openLightbox(next.id);
              }}
              className="absolute right-4 z-20 flex size-10 items-center justify-center rounded-full bg-black/45 text-white/80 backdrop-blur-xs transition hover:bg-black/75 hover:text-white"
            >
              <ChevronRight size={22} />
            </button>
          </>
        )}

        {item.media_type === "video" ? (
          <div className="flex max-h-full max-w-full flex-col items-center gap-2">
            <video
              key={item.id}
              src={mediaUrl(item.id)}
              controls
              autoPlay
              className="max-h-[75vh] max-w-[88vw] rounded-lg bg-black shadow-2xl"
            />
            <div className="flex items-center gap-3 text-[12px] text-white/65">
              {item.video_codec && <span>{item.video_codec}</span>}
              {item.audio_codec && <span>{item.audio_codec}</span>}
              {item.duration_ms && <span className="tabular">{formatDuration(item.duration_ms)}</span>}
              {item.bitrate && <span className="tabular">{Math.round(item.bitrate / 1000)} kbps</span>}
            </div>
          </div>
        ) : compareMode && hasCompare ? (
          /* Before / After Compression Split-Screen Comparator */
          <div className="relative flex max-h-[76vh] max-w-[86vw] select-none flex-col items-center gap-3">
            <div className="relative overflow-hidden rounded-lg border border-white/15 shadow-2xl">
              <img
                src={mediaUrl(item.id)}
                alt={item.file_name}
                className="block max-h-[70vh] max-w-[82vw] object-contain"
                draggable={false}
              />
              <div
                className="absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}
              >
                <img
                  src={compressedUrl(item.id)}
                  alt="Compressed"
                  className="size-full object-contain"
                  draggable={false}
                />
              </div>
              {/* Split handle */}
              <div
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow"
                style={{ left: `${splitPct}%` }}
              />
              <div className="absolute left-3 top-3 rounded-md bg-black/65 px-2 py-1 text-[11.5px] font-medium text-white">
                {t("lightbox.original")} · {formatSize(item.size_bytes)}
              </div>
              <div className="absolute right-3 top-3 rounded-md bg-emerald-600/85 px-2 py-1 text-[11.5px] font-medium text-white">
                {t("lightbox.compressed")} · {formatSize(item.compressed_size)} ({t("lightbox.savedPercent", { percent: savedPct, saved: formatSize(savedBytes) })})
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={splitPct}
                onChange={(e) => setSplitPct(Number(e.target.value))}
                className="absolute inset-0 z-10 size-full cursor-ew-resize opacity-0"
              />
            </div>
          </div>
        ) : (
          /* High-res Photo with Zoom/Pan & Interactive Face Bounding Boxes */
          <div
            className="relative inline-flex items-center justify-center"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transition: dragRef.current ? "none" : "transform 120ms ease-out",
              cursor: zoom > 1 ? "grab" : "default",
            }}
          >
            <img
              src={mediaUrl(item.id)}
              alt={item.file_name}
              draggable={false}
              className="block max-h-[76vh] max-w-[86vw] rounded-sm object-contain shadow-2xl"
            />
            {showFaces &&
              faces.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingFace(f);
                    setSelectedPersonId(f.person_id ?? "__new__");
                    setPersonNameInput(f.person_name ?? "");
                  }}
                  style={{
                    left: `${f.bbox_x * 100}%`,
                    top: `${f.bbox_y * 100}%`,
                    width: `${f.bbox_w * 100}%`,
                    height: `${f.bbox_h * 100}%`,
                  }}
                  className="group absolute rounded-md border-2 border-accent/90 bg-accent/5 transition hover:bg-accent/15"
                >
                  <span className="absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium text-white shadow">
                    {f.person_name || "?"}
                  </span>
                </button>
              ))}
          </div>
        )}
      </div>

      {/* Bottom Filmstrip */}
      {items.length > 1 && (
        <div className="no-scrollbar flex h-[68px] shrink-0 items-center justify-center gap-1.5 overflow-x-auto border-t border-white/10 bg-black/45 px-4">
          {items.slice(Math.max(0, index - 14), Math.min(items.length, index + 15)).map((thumb) => {
            const active = thumb.id === item.id;
            return (
              <button
                key={thumb.id}
                type="button"
                onClick={() => openLightbox(thumb.id)}
                className={cx(
                  "h-11 w-14 shrink-0 overflow-hidden rounded border transition-all",
                  active
                    ? "scale-105 border-accent ring-1 ring-accent"
                    : "border-transparent opacity-55 hover:opacity-100",
                )}
              >
                <img
                  src={thumbUrl(thumb.id, "sm")}
                  alt={thumb.file_name}
                  className="size-full object-cover"
                />
              </button>
            );
          })}
        </div>
      )}

      {/* Assign / Rename Face Modal */}
      <Modal
        open={Boolean(editingFace)}
        onClose={() => setEditingFace(null)}
        title={t("lightbox.assignPerson")}
        width="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditingFace(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" onClick={() => void saveFaceAssignment()}>
              {t("common.save")}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Select value={selectedPersonId} onChange={(e) => setSelectedPersonId(e.target.value)}>
            <option value="__new__">+ {t("people.rename")} / New</option>
            {persons.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.media_count})
              </option>
            ))}
          </Select>
          {selectedPersonId === "__new__" && (
            <TextInput
              autoFocus
              value={personNameInput}
              onChange={(e) => setPersonNameInput(e.target.value)}
              placeholder={t("people.rename")}
              onKeyDown={(e) => e.key === "Enter" && void saveFaceAssignment()}
            />
          )}
        </div>
      </Modal>
    </div>
  );
}
